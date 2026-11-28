using System.Net;
using System.Net.Http.Headers;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Http.Features;

namespace PhoneBox.Agent;

/// <summary>
/// Direct server-side proxy from PhoneBox to atlas_api.
/// Credentials stay on this computer (~/.config/desk_panel_feed/atlas.json and atlas-key) and are never sent to the
/// browser or tablet. Only the explicit panel allow-list is reachable; /api/admin/* and path traversal are rejected.
/// </summary>
internal sealed class AtlasProxy : IDisposable
{
    private readonly HttpClient _http;
    private readonly ILogger<AtlasProxy> _log;
    private readonly string _configPath;
    private readonly string _keyPath;

    private static readonly string[] AllowedPrefixes =
    [
        "chat/",
        "pending-actions",
        "acoes-pendentes",
        "painel/",
        "agents",
        "agendamentos",
    ];

    public AtlasProxy(ILogger<AtlasProxy> log, string? configPath = null, string? keyPath = null, HttpMessageHandler? handler = null)
    {
        _log = log;
        var feedDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".config", "desk_panel_feed");
        _configPath = configPath ?? Path.Combine(feedDir, "atlas.json");
        _keyPath = keyPath ?? Path.Combine(feedDir, "atlas-key");
        _http = handler is not null
            ? new HttpClient(handler, disposeHandler: true)
            : new HttpClient(new SocketsHttpHandler
            {
                AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate,
                PooledConnectionLifetime = TimeSpan.FromMinutes(5),
                ConnectTimeout = TimeSpan.FromSeconds(10),
            });
        // SSE streams can stay open for minutes while the model thinks or runs tools.
        _http.Timeout = Timeout.InfiniteTimeSpan;
    }

    internal sealed record AtlasCredentials(Uri BaseUri, string PersonSub, string ApiKey);

    internal AtlasCredentials? LoadCredentials()
    {
        try
        {
            var envUrl = Environment.GetEnvironmentVariable("ATLAS_API_URL");
            var envSub = Environment.GetEnvironmentVariable("ATLAS_ACTING_USER");
            var envKey = Environment.GetEnvironmentVariable("ATLAS_API_KEY");

            string? url = envUrl;
            string? sub = envSub;
            if ((string.IsNullOrWhiteSpace(url) || string.IsNullOrWhiteSpace(sub)) && File.Exists(_configPath))
            {
                using var doc = JsonDocument.Parse(File.ReadAllText(_configPath));
                var root = doc.RootElement;
                if (string.IsNullOrWhiteSpace(url))
                {
                    if (root.TryGetProperty("url", out var u)) url = u.GetString();
                    else if (root.TryGetProperty("baseUrl", out var u2)) url = u2.GetString();
                    else if (root.TryGetProperty("base_url", out var u3)) url = u3.GetString();
                }
                if (string.IsNullOrWhiteSpace(sub))
                {
                    if (root.TryGetProperty("personSub", out var s)) sub = s.GetString();
                    else if (root.TryGetProperty("person_sub", out var s2)) sub = s2.GetString();
                    else if (root.TryGetProperty("acting_user", out var s3)) sub = s3.GetString();
                }
            }

            var key = !string.IsNullOrWhiteSpace(envKey)
                ? envKey.Trim()
                : File.Exists(_keyPath) ? File.ReadAllText(_keyPath).Trim() : "";

            if (string.IsNullOrWhiteSpace(url) || string.IsNullOrWhiteSpace(key)) return null;
            if (!Uri.TryCreate(url.Trim().TrimEnd('/') + "/", UriKind.Absolute, out var uri)) return null;
            if (uri.Scheme is not ("https" or "http")) return null;
            return new AtlasCredentials(uri, (sub ?? "").Trim(), key);
        }
        catch (Exception ex)
        {
            _log.LogWarning(ex, "AtlasProxy: could not read Atlas configuration");
            return null;
        }
    }

    /// <summary>Public, secret-free configuration status for the panel.</summary>
    public object Status()
    {
        var creds = LoadCredentials();
        return new
        {
            configured = creds is not null,
            baseUrl = creds?.BaseUri.GetLeftPart(UriPartial.Authority),
            hasActingUser = !string.IsNullOrEmpty(creds?.PersonSub),
        };
    }

    internal static bool IsAllowedSubpath(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return false;
        var clean = raw.TrimStart('/');
        if (clean.Length == 0 || clean.Length > 512) return false;
        if (clean.Contains("..", StringComparison.Ordinal) || clean.Contains('\\') || clean.Contains('\0')) return false;
        var decoded = Uri.UnescapeDataString(clean);
        if (decoded.Contains("..", StringComparison.Ordinal) || decoded.Contains('\\') || decoded.Contains('\0')) return false;
        // Explicitly deny admin namespace.
        if (clean.StartsWith("admin", StringComparison.OrdinalIgnoreCase)
            || decoded.StartsWith("admin", StringComparison.OrdinalIgnoreCase))
            return false;

        foreach (var prefix in AllowedPrefixes)
        {
            if (prefix.EndsWith('/'))
            {
                if (clean.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) return true;
            }
            else if (clean.Equals(prefix, StringComparison.OrdinalIgnoreCase)
                || clean.StartsWith(prefix + "/", StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }
        }
        return false;
    }

    public async Task HandleHttpAsync(HttpContext ctx, string subpath, CancellationToken ct)
    {
        if (!IsAllowedSubpath(subpath))
        {
            ctx.Response.StatusCode = StatusCodes.Status403Forbidden;
            await ctx.Response.WriteAsJsonAsync(new { error = "Atlas route not allowed" }, ct);
            return;
        }

        var creds = LoadCredentials();
        if (creds is null)
        {
            ctx.Response.StatusCode = StatusCodes.Status503ServiceUnavailable;
            await ctx.Response.WriteAsJsonAsync(new { error = "Atlas não configurado (~/.config/desk_panel_feed/atlas.json + atlas-key)." }, ct);
            return;
        }

        var cleanSubpath = subpath.TrimStart('/');
        var targetUri = new Uri(creds.BaseUri, $"api/{cleanSubpath}{ctx.Request.QueryString}");
        using var reqMsg = new HttpRequestMessage(new HttpMethod(ctx.Request.Method), targetUri);
        reqMsg.Headers.Authorization = new AuthenticationHeaderValue("Bearer", creds.ApiKey);
        if (!string.IsNullOrEmpty(creds.PersonSub))
            reqMsg.Headers.TryAddWithoutValidation("X-GVI-Acting-User", creds.PersonSub);
        reqMsg.Headers.TryAddWithoutValidation("X-GVI-App", "panel");

        if (ctx.Request.Headers.TryGetValue("Accept", out var accept) && !string.IsNullOrEmpty(accept))
            reqMsg.Headers.TryAddWithoutValidation("Accept", accept.ToString());
        if (ctx.Request.Headers.TryGetValue("Last-Event-ID", out var lastId) && !string.IsNullOrEmpty(lastId))
            reqMsg.Headers.TryAddWithoutValidation("Last-Event-ID", lastId.ToString());

        var hasBody = ctx.Request.Method is "POST" or "PUT" or "PATCH";
        if (hasBody)
        {
            // Cap request body at 2 MB (chat messages, speech text, confirmations are small JSON payloads).
            using var ms = new MemoryStream();
            var buf = new byte[16 * 1024];
            long total = 0;
            while (true)
            {
                var read = await ctx.Request.Body.ReadAsync(buf, ct);
                if (read == 0) break;
                total += read;
                if (total > 2 * 1024 * 1024)
                {
                    ctx.Response.StatusCode = StatusCodes.Status413PayloadTooLarge;
                    return;
                }
                ms.Write(buf, 0, read);
            }
            if (total > 0)
            {
                var content = new ByteArrayContent(ms.ToArray());
                if (!string.IsNullOrWhiteSpace(ctx.Request.ContentType)
                    && MediaTypeHeaderValue.TryParse(ctx.Request.ContentType, out var mediaType))
                {
                    content.Headers.ContentType = mediaType;
                }
                else
                {
                    content.Headers.ContentType = new MediaTypeHeaderValue("application/json");
                }
                reqMsg.Content = content;
            }
        }

        HttpResponseMessage upstream;
        try
        {
            upstream = await _http.SendAsync(reqMsg, HttpCompletionOption.ResponseHeadersRead, ct);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            return;
        }
        catch (Exception ex)
        {
            _log.LogWarning("AtlasProxy: upstream error on {Subpath}: {Message}", cleanSubpath, ex.Message);
            ctx.Response.StatusCode = StatusCodes.Status502BadGateway;
            await ctx.Response.WriteAsJsonAsync(new { error = "Não foi possível conectar ao Atlas agora." }, ct);
            return;
        }

        using (upstream)
        {
            ctx.Response.StatusCode = (int)upstream.StatusCode;
            var contentType = upstream.Content.Headers.ContentType?.ToString();
            if (!string.IsNullOrEmpty(contentType))
                ctx.Response.ContentType = contentType;
            if (upstream.Content.Headers.ContentDisposition is { } disp)
                ctx.Response.Headers.ContentDisposition = disp.ToString();
            ctx.Response.Headers.CacheControl = "no-store";

            var isSse = contentType is not null && contentType.Contains("text/event-stream", StringComparison.OrdinalIgnoreCase);
            if (isSse)
            {
                ctx.Response.Headers["X-Accel-Buffering"] = "no";
                ctx.Features.Get<IHttpResponseBodyFeature>()?.DisableBuffering();
            }

            await using var stream = await upstream.Content.ReadAsStreamAsync(ct);
            if (isSse)
            {
                var chunk = new byte[4096];
                while (true)
                {
                    int n;
                    try { n = await stream.ReadAsync(chunk, ct); }
                    catch (OperationCanceledException) when (ct.IsCancellationRequested) { break; }
                    if (n == 0) break;
                    await ctx.Response.Body.WriteAsync(chunk.AsMemory(0, n), ct);
                    await ctx.Response.Body.FlushAsync(ct);
                }
            }
            else
            {
                try { await stream.CopyToAsync(ctx.Response.Body, ct); }
                catch (OperationCanceledException) when (ct.IsCancellationRequested) { }
            }
        }
    }

    /// <summary>Spec 2 Live Voice relay: bridges the browser WebSocket to atlas_api /api/live with server-side auth.</summary>
    public async Task HandleLiveWebSocketAsync(HttpContext ctx, CancellationToken ct)
    {
        if (!ctx.WebSockets.IsWebSocketRequest)
        {
            ctx.Response.StatusCode = StatusCodes.Status400BadRequest;
            return;
        }
        var creds = LoadCredentials();
        if (creds is null)
        {
            ctx.Response.StatusCode = StatusCodes.Status503ServiceUnavailable;
            return;
        }

        var wsScheme = creds.BaseUri.Scheme.Equals("https", StringComparison.OrdinalIgnoreCase) ? "wss" : "ws";
        var upstreamUri = new UriBuilder(creds.BaseUri)
        {
            Scheme = wsScheme,
            Port = creds.BaseUri.IsDefaultPort ? -1 : creds.BaseUri.Port,
            Path = "/api/live",
            Query = ctx.Request.QueryString.HasValue ? ctx.Request.QueryString.Value!.TrimStart('?') : "",
        }.Uri;

        using var upstream = new ClientWebSocket();
        upstream.Options.SetRequestHeader("Authorization", $"Bearer {creds.ApiKey}");
        if (!string.IsNullOrEmpty(creds.PersonSub))
            upstream.Options.SetRequestHeader("X-GVI-Acting-User", creds.PersonSub);
        upstream.Options.SetRequestHeader("X-GVI-App", "panel");

        try
        {
            await upstream.ConnectAsync(upstreamUri, ct);
        }
        catch (Exception ex)
        {
            _log.LogInformation("AtlasProxy: live voice upstream unavailable: {Message}", ex.Message);
            ctx.Response.StatusCode = StatusCodes.Status503ServiceUnavailable;
            await ctx.Response.WriteAsJsonAsync(new { error = "Voz ao vivo ainda não está ativa neste ambiente do Atlas." }, ct);
            return;
        }

        using var client = await ctx.WebSockets.AcceptWebSocketAsync();
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(ct);

        async Task PumpAsync(WebSocket src, WebSocket dst)
        {
            var buffer = new byte[16 * 1024];
            try
            {
                while (src.State == WebSocketState.Open && dst.State == WebSocketState.Open && !linked.IsCancellationRequested)
                {
                    var res = await src.ReceiveAsync(buffer, linked.Token);
                    if (res.MessageType == WebSocketMessageType.Close)
                    {
                        if (dst.State is WebSocketState.Open or WebSocketState.CloseReceived)
                            await dst.CloseAsync(res.CloseStatus ?? WebSocketCloseStatus.NormalClosure, res.CloseStatusDescription, CancellationToken.None);
                        break;
                    }
                    await dst.SendAsync(buffer.AsMemory(0, res.Count), res.MessageType, res.EndOfMessage, linked.Token);
                }
            }
            catch (OperationCanceledException) { }
            catch (WebSocketException) { }
            finally { linked.Cancel(); }
        }

        await Task.WhenAll(PumpAsync(client, upstream), PumpAsync(upstream, client));
    }

    public void Dispose() => _http.Dispose();
}
