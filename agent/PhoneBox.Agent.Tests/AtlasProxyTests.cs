using System.Net;
using Microsoft.AspNetCore.Http;
using Xunit;

namespace PhoneBox.Agent.Tests;

public sealed class AtlasProxyTests
{
    [Theory]
    [InlineData("chat/conversations", true)]
    [InlineData("chat/conversations/abc-123/stream", true)]
    [InlineData("chat/speech", true)]
    [InlineData("chat/models", true)]
    [InlineData("chat/files/f-1", true)]
    [InlineData("pending-actions", true)]
    [InlineData("pending-actions/pa-1/confirm", true)]
    [InlineData("pending-actions/pa-1/reject", true)]
    [InlineData("painel/resumo", true)]
    [InlineData("agents", true)]
    [InlineData("agendamentos/ag-1/executar", true)]
    [InlineData("admin/users", false)]
    [InlineData("admin", false)]
    [InlineData("chat/../admin/users", false)]
    [InlineData("chat/%2e%2e/admin/users", false)]
    [InlineData("settings", false)]
    [InlineData("", false)]
    public void SubpathAllowListBlocksAdminAndTraversal(string subpath, bool expected)
        => Assert.Equal(expected, AtlasProxy.IsAllowedSubpath(subpath));

    [Fact]
    public void LanAllowsAtlasAndPanelBrowserCookieAuth()
    {
        Assert.True(Lan.AllowedOverLan(new PathString("/api/atlas/chat/conversations")));
        Assert.True(Lan.AllowedOverLan(new PathString("/api/atlas/pending-actions")));
        Assert.True(Lan.AllowedOverLan(new PathString("/api/atlas/status")));

        var cfg = new LanConfig { Enabled = true, Token = "phone-secret-token", WebhookToken = "hook-secret-token" };
        Assert.True(Lan.AuthorizePanelBrowser(cfg, "/panel/", "192.168.15.3:8766", "", "phone-secret-token"));
        Assert.True(Lan.AuthorizePanelBrowser(cfg, "/api/atlas/chat/conversations", "192.168.15.3:8766", "https://192.168.15.3:8766", "phone-secret-token"));
        Assert.False(Lan.AuthorizePanelBrowser(cfg, "/api/atlas/chat/conversations", "192.168.15.3:8766", "https://evil.example", "phone-secret-token"));
        Assert.False(Lan.AuthorizePanelBrowser(cfg, "/api/settings", "192.168.15.3:8766", "https://192.168.15.3:8766", "phone-secret-token"));
        Assert.False(Lan.AuthorizePanelBrowser(cfg, "/panel/", "192.168.15.3:8766", "", "hook-secret-token"));
    }
}
