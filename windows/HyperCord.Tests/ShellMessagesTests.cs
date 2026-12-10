using System.Collections.Generic;
using HyperCord;
using Xunit;

namespace HyperCord.Tests;

public sealed class ShellMessagesTests
{
    [Fact]
    public void DefaultsToEnglishAndFallsBackForUnsupportedLocales()
    {
        Assert.Equal("Open HyperCord", ShellMessages.Get("tray.open"));
        Assert.Equal("Open HyperCord", ShellMessages.Get("tray.open", "en"));
        Assert.Equal("Open HyperCord", ShellMessages.Get("tray.open", "ja"));
        Assert.Equal("Open HyperCord", ShellMessages.Get("tray.open", ""));
        Assert.Equal("Открыть HyperCord", ShellMessages.Get("tray.open", "ru"));
        Assert.Equal("Production (hc.nexxrt.com)", ShellMessages.Get("tray.production", "en"));
        Assert.Equal("Продакшен (hc.nexxrt.com)", ShellMessages.Get("tray.production", "ru"));
        Assert.Equal("Staging (gazenwagen.nexxrt.com)", ShellMessages.Get("tray.staging", "en"));
        Assert.Equal("Стейджинг (gazenwagen.nexxrt.com)", ShellMessages.Get("tray.staging", "ru"));
    }

    [Fact]
    public void EveryKeyHasNonEmptyEnglishAndRussianTranslations()
    {
        Assert.True(ShellMessages.Keys.Count >= 20);
        foreach (var key in ShellMessages.Keys)
        {
            var en = ShellMessages.Get(key, "en");
            var ru = ShellMessages.Get(key, "ru");
            Assert.False(string.IsNullOrWhiteSpace(en));
            Assert.False(string.IsNullOrWhiteSpace(ru));
        }
    }

    [Fact]
    public void FormatsPlaceholdersWithoutMutatingOtherKeys()
    {
        var msg = ShellMessages.Format("updates.available", "en", ("latest", "2.4.0"), ("current", "2.3.0"));
        Assert.Contains("v2.4.0", msg);
        Assert.Contains("v2.3.0", msg);
        Assert.DoesNotContain("{latest}", msg);
        Assert.DoesNotContain("{current}", msg);
    }

    [Fact]
    public void RejectsUnknownKeys()
    {
        Assert.Throws<KeyNotFoundException>(() => ShellMessages.Get("nonexistent.key"));
    }
}
