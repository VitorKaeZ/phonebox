using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace PhoneBox.Agent;

/// <summary>
/// Atlas Code (a T3 Code fork) approvals and questions on the phone. Atlas runs Claude through the Agent SDK and answers
/// its prompts in its own window, so the Claude Code hook never sees them; instead Atlas serves a loopback bridge
/// (its <c>panel-bridge.json</c> names the address and token) that lists what waits for the user and takes the answer.
/// Each request becomes the usual approval card; an answer goes back through the bridge, and a request answered in
/// Atlas first leaves the bridge's list, which withdraws the card.
/// </summary>
public sealed class AtlasCodeApprovals : BackgroundService
{
    internal sealed record BridgeInfo(
        [property: JsonPropertyName("url")] string Url,
        [property: JsonPropertyName("token")] string Token);

    internal sealed record BridgeOption(
        [property: JsonPropertyName("decision")] string? Decision,
        [property: JsonPropertyName("value")] string? Value,
        [property: JsonPropertyName("label")] string Label,
        [property: JsonPropertyName("description")] string? Description);

    internal sealed record BridgeQuestion(
        [property: JsonPropertyName("id")] string Id,
        [property: JsonPropertyName("header")] string Header,
        [property: JsonPropertyName("question")] string Question,
        [property: JsonPropertyName("multiSelect")] bool MultiSelect,
        [property: JsonPropertyName("allowCustomAnswer")] bool AllowCustomAnswer,
        [property: JsonPropertyName("options")] BridgeOption[] Options);

    internal sealed record BridgeRequest(
        [property: JsonPropertyName("id")] string Id,
        [property: JsonPropertyName("threadId")] string ThreadId,
        [property: JsonPropertyName("threadTitle")] string ThreadTitle,
        [property: JsonPropertyName("kind")] string Kind,
        [property: JsonPropertyName("requestKind")] string? RequestKind,
        [property: JsonPropertyName("title")] string? Title,
        [property: JsonPropertyName("detail")] string? Detail,
        [property: JsonPropertyName("options")] BridgeOption[]? Options,
        [property: JsonPropertyName("questions")] BridgeQuestion[]? Questions);

    private sealed record BridgeList([property: JsonPropertyName("requests")] BridgeRequest[] Requests);

    public const string Source = "Atlas Code";
    private const int PollMs = 1000;
    private const int MaxOffered = 8;
    private static readonly TimeSpan HttpTimeout = TimeSpan.FromSeconds(4);
    private static readonly string BridgeFile = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".t3", "userdata", "panel-bridge.json");

    private readonly ApprovalStore _approvals;
    private readonly ConfigStore? _config;
    private readonly ILogger<AtlasCodeApprovals> _log;
    private readonly HttpClient _http = new() { Timeout = HttpTimeout };
    // "threadId|requestId" → the offer in flight and the cancel that withdraws its card
    private readonly ConcurrentDictionary<string, (Task Task, CancellationTokenSource Cancel, long ExpiresAt)> _offered = new();
    // offers that ran out or were dismissed with "Got it": not offered again while Atlas still lists them
    private readonly ConcurrentDictionary<string, byte> _settled = new();

    public AtlasCodeApprovals(ApprovalStore approvals, ILogger<AtlasCodeApprovals> log, ConfigStore? config = null)
    {
        _approvals = approvals;
        _log = log;
        _config = config;
    }

    // The same switches and timings as the other agents' prompts (Settings › General).
    private (bool OnlyWhenAway, int TimeoutSec, int CountdownSec) Settings =>
        _config?.Get().OpenCode is { } c ? (c.OnlyWhenAway, c.TimeoutSec, c.AlwaysCountdownSec) : (false, 90, 10);

    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            try { await PollOnceAsync(ct); }
            catch (OperationCanceledException) when (ct.IsCancellationRequested) { break; }
            catch (Exception ex) { _log.LogDebug("atlas code approvals: {Msg}", ex.Message); }
            try { await Task.Delay(PollMs, ct); } catch (OperationCanceledException) { break; }
        }
        WithdrawAll();
        _http.Dispose();
    }

    internal async Task PollOnceAsync(CancellationToken ct)
    {
        FreeEndedOffers();
        if (!ApprovalStore.PhoneConnected) return;
        var bridge = ReadBridge();
        if (bridge is null) { WithdrawAll(); return; }
        var requests = await ListAsync(bridge, ct);
        if (requests is null) return; // unread is not empty: keep the cards as they are

        var live = requests.ToDictionary(r => Key(r), r => r);
        foreach (var key in _offered.Keys.Where(k => !live.ContainsKey(k)).ToList()) Withdraw(key);
        foreach (var key in _settled.Keys.Where(k => !live.ContainsKey(k)).ToList()) _settled.TryRemove(key, out _);

        var (onlyWhenAway, timeoutSec, countdownSec) = Settings;
        if (onlyWhenAway && Idle.Seconds() < 60) return;
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var expiresAt = now + Math.Clamp(timeoutSec, 10, 3600) * 1000L;
        foreach (var (key, request) in live)
        {
            if (_offered.Count >= MaxOffered) break;
            if (_offered.ContainsKey(key) || _settled.ContainsKey(key)) continue;
            var cancel = new CancellationTokenSource();
            _offered[key] = (OfferAsync(key, bridge, request, now, expiresAt, countdownSec, cancel.Token), cancel, expiresAt);
        }
    }

    private static string Key(BridgeRequest r) => r.ThreadId + "|" + r.Id;

    private async Task OfferAsync(string key, BridgeInfo bridge, BridgeRequest request, long now, long expiresAt,
        int countdownSec, CancellationToken ct)
    {
        try
        {
            var approval = ToApproval(request, now, expiresAt, countdownSec);
            var answer = await _approvals.AskAsync(approval, ct);
            if (answer is null) return;
            if (answer == "skip") { _settled[key] = 1; return; }
            var body = ReplyBody(request, answer);
            if (body is not null) await ReplyAsync(bridge, request, body, CancellationToken.None); // a taken answer is delivered even if withdrawn
        }
        catch (OperationCanceledException) { }
        catch (Exception ex) { _log.LogDebug("atlas code request {Id}: {Msg}", request.Id, ex.Message); }
    }

    internal static Approval ToApproval(BridgeRequest r, long now, long expiresAt, int countdownSec)
    {
        if (r.Kind == "question")
        {
            // One single-choice question fits the card's buttons; anything richer is shown and answered in Atlas.
            var single = r.Questions is { Length: 1 } qs && !qs[0].MultiSelect ? qs[0] : null;
            return new Approval(
                Id: ApprovalStore.NewId(), Source: Source, Session: r.ThreadId, Project: r.ThreadTitle, Cwd: "",
                Tool: single?.Header ?? "Atlas Code has questions",
                Detail: single?.Question ?? string.Join("\n", (r.Questions ?? []).Select(q => "• " + q.Question)),
                Description: null, CreatedAt: now, ExpiresAt: expiresAt, Kind: "question",
                Options: single is { Options.Length: > 0 }
                    ? single.Options.Select(o => new ApprovalOption(o.Value ?? o.Label, o.Label, o.Description)).ToArray()
                    : null,
                Custom: single?.AllowCustomAnswer == true);
        }
        var always = AlwaysDecision(r) is not null;
        return new Approval(
            Id: ApprovalStore.NewId(), Source: Source, Session: r.ThreadId, Project: r.ThreadTitle, Cwd: "",
            Tool: ToolTitle(r), Detail: r.Detail ?? "", Description: null, CreatedAt: now, ExpiresAt: expiresAt,
            Always: always, AlwaysNotBefore: always ? now + Math.Clamp(countdownSec, 0, 60) * 1000L : 0,
            AlwaysPattern: always ? r.Options!.First(o => o.Decision == AlwaysDecision(r)).Label : null);
    }

    /// <summary>The broadest "allow from now on" Atlas offers for this request, if any.</summary>
    private static string? AlwaysDecision(BridgeRequest r) =>
        r.Options?.Select(o => o.Decision).FirstOrDefault(d => d == "acceptAlways")
        ?? r.Options?.Select(o => o.Decision).FirstOrDefault(d => d == "acceptForSession");

    private static string ToolTitle(BridgeRequest r) => r.RequestKind switch
    {
        "command" => "Run a command",
        "file-read" => "Read a file",
        "file-change" => "Change files",
        _ => r.Title is { Length: > 0 } t ? t : "Permission",
    };

    /// <summary>The bridge's body for a card's answer: a decision for an approval, the picked value for a question.</summary>
    internal static object? ReplyBody(BridgeRequest r, string answer)
    {
        if (r.Kind == "question")
            return r.Questions is { Length: 1 } qs
                ? new { answers = new Dictionary<string, string> { [qs[0].Id] = answer } }
                : null;
        var decision = answer switch
        {
            "allow" => "accept",
            "always" => AlwaysDecision(r) ?? "accept",
            "deny" => "decline",
            _ => null,
        };
        return decision is null ? null : new { decision };
    }

    private async Task ReplyAsync(BridgeInfo bridge, BridgeRequest r, object body, CancellationToken ct)
    {
        using var content = new StringContent(JsonSerializer.Serialize(body), Encoding.UTF8, "application/json");
        using var message = new HttpRequestMessage(HttpMethod.Post,
            $"{bridge.Url}/v1/requests/{Uri.EscapeDataString(r.ThreadId)}/{Uri.EscapeDataString(r.Id)}/respond")
        { Content = content };
        message.Headers.Authorization = new AuthenticationHeaderValue("Bearer", bridge.Token);
        using var res = await _http.SendAsync(message, ct);
        if (res.IsSuccessStatusCode) _log.LogInformation("atlas code request {Id}: answered from the phone", r.Id);
        else if (res.StatusCode == HttpStatusCode.Conflict) _log.LogDebug("atlas code request {Id}: already answered in Atlas", r.Id);
        else _log.LogDebug("atlas code request {Id}: reply failed with {Status}", r.Id, (int)res.StatusCode);
    }

    private async Task<BridgeRequest[]?> ListAsync(BridgeInfo bridge, CancellationToken ct)
    {
        try
        {
            using var message = new HttpRequestMessage(HttpMethod.Get, $"{bridge.Url}/v1/requests");
            message.Headers.Authorization = new AuthenticationHeaderValue("Bearer", bridge.Token);
            using var res = await _http.SendAsync(message, ct);
            if (!res.IsSuccessStatusCode) return null;
            return (await res.Content.ReadFromJsonAsync<BridgeList>(ct))?.Requests;
        }
        catch (HttpRequestException) { return null; }
        catch (TaskCanceledException) when (!ct.IsCancellationRequested) { return null; }
    }

    /// <summary>The bridge Atlas wrote at start-up; only a loopback address is accepted.</summary>
    private static BridgeInfo? ReadBridge()
    {
        try
        {
            if (!File.Exists(BridgeFile)) return null;
            var info = JsonSerializer.Deserialize<BridgeInfo>(File.ReadAllText(BridgeFile));
            if (info is null || info.Token.Length == 0) return null;
            return Uri.TryCreate(info.Url, UriKind.Absolute, out var url) && url.IsLoopback ? info : null;
        }
        catch (Exception) { return null; }
    }

    internal sealed record BridgeThread(
        [property: JsonPropertyName("id")] string Id,
        [property: JsonPropertyName("title")] string Title,
        [property: JsonPropertyName("state")] string State,
        [property: JsonPropertyName("waitingFor")] string? WaitingFor,
        [property: JsonPropertyName("updatedAt")] long UpdatedAt);

    private sealed record BridgeThreads([property: JsonPropertyName("threads")] BridgeThread[] Threads);

    private static readonly HttpClient SessionsHttp = new() { Timeout = HttpTimeout };

    /// <summary>
    /// Atlas Code's recent chats as sessions. Atlas starts Claude only while a chat is answering, so its session files
    /// come and go within seconds; the bridge knows every chat and whether it is busy or waiting for the user.
    /// The chat title is drawn from the prompts, so like Claude Code's it is shared only when titles are on.
    /// </summary>
    internal static async Task<IReadOnlyList<AgentSession>> ReadSessionsAsync(CancellationToken ct)
    {
        var bridge = ReadBridge();
        if (bridge is null) return [];
        try
        {
            using var message = new HttpRequestMessage(HttpMethod.Get, $"{bridge.Url}/v1/threads");
            message.Headers.Authorization = new AuthenticationHeaderValue("Bearer", bridge.Token);
            using var res = await SessionsHttp.SendAsync(message, ct);
            if (!res.IsSuccessStatusCode) return [];
            var threads = (await res.Content.ReadFromJsonAsync<BridgeThreads>(ct))?.Threads ?? [];
            return threads.Select(ToSession).ToList();
        }
        catch (HttpRequestException) { return []; }
        catch (TaskCanceledException) when (!ct.IsCancellationRequested) { return []; }
    }

    internal static AgentSession ToSession(BridgeThread t) => new(
        Id: "claude:atlas-" + t.Id, Tool: "claude", Name: Source, Project: Source,
        Status: t.State is "busy" or "waiting" ? t.State : "idle", WaitingFor: t.WaitingFor,
        Since: t.UpdatedAt, StartedAt: t.UpdatedAt, Title: t.Title);

    private void FreeEndedOffers()
    {
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        foreach (var key in _offered.Keys.ToList())
        {
            var (task, _, expiresAt) = _offered[key];
            if (expiresAt <= now) { Withdraw(key); _settled[key] = 1; }
            else if (task.IsCompleted) _offered.TryRemove(key, out _);
        }
    }

    private void Withdraw(string key)
    {
        if (_offered.TryRemove(key, out var offer)) offer.Cancel.Cancel();
    }

    private void WithdrawAll()
    {
        foreach (var key in _offered.Keys.ToList()) Withdraw(key);
    }
}
