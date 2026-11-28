using System.Text.Json;
using PhoneBox.Agent;
using Xunit;
using static PhoneBox.Agent.AtlasCodeApprovals;

/// <summary>
/// Atlas Code requests from its panel bridge: how each becomes a phone card, and how the card's answer is turned back
/// into the bridge's reply (a decision for an approval, the picked value for a question).
/// </summary>
public sealed class AtlasCodeApprovalsTests
{
    private static BridgeRequest Approval(params BridgeOption[] options) => new(
        Id: "req-1", ThreadId: "thread-1", ThreadTitle: "Fix login", Kind: "approval", RequestKind: "command",
        Title: "Bash", Detail: "rm -rf dist", Options: options, Questions: null);

    private static BridgeRequest Question(bool multiSelect = false, bool custom = false, int count = 1) => new(
        Id: "req-2", ThreadId: "thread-1", ThreadTitle: "Fix login", Kind: "question", RequestKind: null, Title: null,
        Detail: null, Options: null,
        Questions: Enumerable.Range(0, count).Select(i => new BridgeQuestion(
            Id: $"q{i}", Header: "Framework", Question: "Which one?", MultiSelect: multiSelect, AllowCustomAnswer: custom,
            Options: [new BridgeOption(null, "react", "React", "UI library"), new BridgeOption(null, null, "Vue", "Other")]))
            .ToArray());

    private static string Json(object? body) => JsonSerializer.Serialize(body);

    [Fact]
    public void ApprovalBecomesAPermissionCardWithTheCommand()
    {
        var card = ToApproval(Approval(new BridgeOption("accept", null, "Allow", null)), 1_000, 91_000, 10);

        Assert.Equal("permission", card.Kind);
        Assert.Equal("Run a command", card.Tool);
        Assert.Equal("rm -rf dist", card.Detail);
        Assert.Equal("Fix login", card.Project);
        Assert.False(card.Always);
    }

    [Fact]
    public void AllowAlwaysIsOfferedOnlyWhenAtlasOffersIt_AfterTheCountdown()
    {
        var card = ToApproval(Approval(
            new BridgeOption("accept", null, "Allow", null),
            new BridgeOption("acceptForSession", null, "Allow for this session", null)), 1_000, 91_000, 10);

        Assert.True(card.Always);
        Assert.Equal(11_000, card.AlwaysNotBefore);
        Assert.Equal("Allow for this session", card.AlwaysPattern);
    }

    [Theory]
    [InlineData("allow", """{"decision":"accept"}""")]
    [InlineData("deny", """{"decision":"decline"}""")]
    [InlineData("always", """{"decision":"acceptAlways"}""")]
    public void ApprovalAnswersMapToAtlasDecisions(string answer, string expected)
    {
        var request = Approval(
            new BridgeOption("acceptForSession", null, "Session", null),
            new BridgeOption("acceptAlways", null, "Always", null));

        Assert.Equal(expected, Json(ReplyBody(request, answer)));
    }

    [Fact]
    public void ASingleChoiceQuestionGetsItsButtons_AndThePickGoesBackUnderTheQuestionId()
    {
        var request = Question(custom: true);
        var card = ToApproval(request, 1_000, 91_000, 10);

        Assert.Equal("question", card.Kind);
        Assert.Equal(["react", "Vue"], card.Options!.Select(o => o.Value));
        Assert.True(card.Custom);
        Assert.Equal("""{"answers":{"q0":"react"}}""", Json(ReplyBody(request, "react")));
    }

    [Theory]
    [InlineData(true, 1)]
    [InlineData(false, 2)]
    public void QuestionsTheCardCannotAnswerAreShownWithoutButtons_AndSendNothing(bool multiSelect, int count)
    {
        var request = Question(multiSelect, count: count);
        var card = ToApproval(request, 1_000, 91_000, 10);

        Assert.Null(card.Options);
        Assert.False(card.Custom);
        if (count > 1) Assert.Null(ReplyBody(request, "react"));
    }

    [Theory]
    [InlineData("busy", "approval", "busy")]
    [InlineData("waiting", "input", "waiting")]
    [InlineData("whatever", null, "idle")]
    public void AChatBecomesAClaudeSession_WithItsTitleKeptForTheTitleSwitch(string state, string? waitingFor, string expected)
    {
        var session = ToSession(new BridgeThread("t1", "Fix the login", state, waitingFor, 1_000));

        Assert.Equal("claude:atlas-t1", session.Id);
        Assert.Equal("claude", session.Tool);
        Assert.Equal("Atlas Code", session.Name); // the title is prompt-derived: shown only when titles are shared
        Assert.Equal("Fix the login", session.Title);
        Assert.Equal(expected, session.Status);
    }
}
