using System;
namespace Funky.Libs;

// Draw is never registered outside Windows by the upstream CLI.
internal static class LibDraw {
    internal static VarList Generate() => throw new PlatformNotSupportedException("Windows graphics unavailable");
}

internal static class LibSound {
    internal static VarList Generate() {
        var result = new VarList();
        result["loadSound"] = new VarFunction(_ => throw new PlatformNotSupportedException("Audio unavailable in the browser worker"));
        return result;
    }
}
