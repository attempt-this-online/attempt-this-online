using System;
using System.Collections.Generic;
using System.Collections.ObjectModel;
using System.Globalization;
using System.IO;
using System.Management.Automation;
using System.Management.Automation.Host;
using System.Management.Automation.Runspaces;
using System.Runtime.InteropServices.JavaScript;
using System.Security;
using System.Text;
using Microsoft.PowerShell.Commands;

namespace Ato;

public static partial class PowerShellBrowser
{
    private const int Limit = 128 * 1024;
    private static readonly UTF8Encoding Utf8 = new(false);
    public static void Main() { }

    [JSImport("write", "ato")]
    internal static partial void Write(int channel, byte[] bytes);

    [JSExport]
    public static int Run(byte[] code, byte[] input, string[] arguments)
    {
        Directory.CreateDirectory("/ATO/context");
        Directory.CreateDirectory("/opt/powershell");
        File.WriteAllBytes("/ATO/code", code);
        File.WriteAllBytes("/ATO/input", input);
        Directory.SetCurrentDirectory("/ATO/context");
        Environment.SetEnvironmentVariable("HOME", "/ATO");
        Environment.SetEnvironmentVariable("POWERSHELL_TELEMETRY_OPTOUT", "1");

        // The lifetime of the runspace is the lifetime of this worker. Runspace.Dispose
        // attempts a blocking wait on a monitor, which is not supported on browser Mono.
        var stdout = new Output(0);
        var stderr = new Output(1);
        using var stdin = new StreamReader(new MemoryStream(input), Utf8, true);
        var host = new BrowserHost(new BrowserUI(stdout, stderr));
        var state = InitialSessionState.Create();
        state.LanguageMode = PSLanguageMode.ConstrainedLanguage;
        state.ThrowOnRunspaceOpenError = true;
        state.Variables.Add(new SessionStateVariableEntry("PSModuleAutoLoadingPreference", "None", null, ScopedItemOptions.Constant));
        Add<ForEachObjectCommand>(state, "ForEach-Object", "%", "foreach");
        Add<WhereObjectCommand>(state, "Where-Object", "?", "where");
        Add<WriteOutputCommand>(state, "Write-Output", "echo", "write");
        Add<WriteErrorCommand>(state, "Write-Error");
        Add<WriteWarningCommand>(state, "Write-Warning");
        Add<SelectObjectCommand>(state, "Select-Object", "select");
        Add<MeasureObjectCommand>(state, "Measure-Object", "measure");
        Add<SortObjectCommand>(state, "Sort-Object", "sort");
        Add<GroupObjectCommand>(state, "Group-Object", "group");
        Add<OutStringCommand>(state, "Out-String");
        Add<ConvertToJsonCommand>(state, "ConvertTo-Json");
        Add<ConvertFromJsonCommand>(state, "ConvertFrom-Json");
        Add<GetDateCommand>(state, "Get-Date");

        var runspace = RunspaceFactory.CreateRunspace(host, state);
        runspace.ThreadOptions = PSThreadOptions.UseCurrentThread;
        runspace.Open();
        var shell = PowerShell.Create();
        shell.Runspace = runspace;
        // Running an external script would let the engine resolve a host executable.
        // Decode the original bytes with PowerShell's Unicode BOM/UTF-8 conventions.
        using var source = new StreamReader(new MemoryStream(code), Utf8, true);
        shell.AddScript(source.ReadToEnd());
        foreach (var arg in arguments) shell.AddArgument(arg);

        var results = new PSDataCollection<PSObject>();
        var stdinItems = new PSDataCollection<object>();
        foreach (var line in ReadLines(stdin)) stdinItems.Add(line);
        stdinItems.Complete();
        results.DataAdded += (_, _) => { foreach (var item in results.ReadAll()) stdout.Line(item?.ToString() ?? ""); };
        shell.Streams.Error.DataAdded += (_, _) => { foreach (var err in shell.Streams.Error.ReadAll()) stderr.Line(err.ToString()); };
        shell.Streams.Warning.DataAdded += (_, _) => { foreach (var warning in shell.Streams.Warning.ReadAll()) stdout.Line("WARNING: " + warning.Message); };
        try
        {
            shell.Invoke(stdinItems, results, new PSInvocationSettings { ApartmentState = System.Threading.ApartmentState.Unknown });
            return host.Status & 255;
        }
        catch (RuntimeException error)
        {
            stderr.Line(error.Message);
            return 1;
        }
    }

    private static IEnumerable<string> ReadLines(TextReader input)
    {
        while (input.ReadLine() is { } line) yield return line;
    }

    private static void Add<T>(InitialSessionState state, string name, params string[] aliases) where T : Cmdlet
    {
        state.Commands.Add(new SessionStateCmdletEntry(name, typeof(T), null));
        foreach (var alias in aliases) state.Commands.Add(new SessionStateAliasEntry(alias, name));
    }

    private sealed class BrowserHost(BrowserUI ui) : PSHost
    {
        public int Status { get; private set; }
        public override Guid InstanceId { get; } = Guid.NewGuid();
        public override string Name => "ATO Browser";
        public override Version Version => new(1, 0);
        public override PSHostUserInterface UI => ui;
        public override CultureInfo CurrentCulture => CultureInfo.InvariantCulture;
        public override CultureInfo CurrentUICulture => CultureInfo.InvariantCulture;
        public override void SetShouldExit(int exitCode) => Status = exitCode;
        public override void EnterNestedPrompt() => throw new PSNotSupportedException();
        public override void ExitNestedPrompt() => throw new PSNotSupportedException();
        public override void NotifyBeginApplication() { }
        public override void NotifyEndApplication() { }
    }

    private sealed class BrowserUI(Output stdout, Output stderr) : PSHostUserInterface
    {
        public override PSHostRawUserInterface RawUI => null;
        public override string ReadLine() => throw new PSNotSupportedException("Browser PowerShell has no interactive console");
        public override SecureString ReadLineAsSecureString() => throw new PSNotSupportedException();
        public override void Write(string value) => stdout.Emit(value);
        public override void Write(ConsoleColor fg, ConsoleColor bg, string value) => Write(value);
        public override void WriteLine(string value) => stdout.Line(value);
        public override void WriteErrorLine(string value) => stderr.Line(value);
        public override void WriteDebugLine(string value) => stdout.Line("DEBUG: " + value);
        public override void WriteVerboseLine(string value) => stdout.Line("VERBOSE: " + value);
        public override void WriteWarningLine(string value) => stdout.Line("WARNING: " + value);
        public override void WriteProgress(long sourceId, ProgressRecord record) { }
        public override Dictionary<string, PSObject> Prompt(string caption, string message, Collection<FieldDescription> descriptions) => throw new PSNotSupportedException();
        public override int PromptForChoice(string caption, string message, Collection<ChoiceDescription> choices, int defaultChoice) => throw new PSNotSupportedException();
        public override PSCredential PromptForCredential(string caption, string message, string userName, string targetName) => throw new PSNotSupportedException();
        public override PSCredential PromptForCredential(string caption, string message, string userName, string targetName, PSCredentialTypes kinds, PSCredentialUIOptions options) => throw new PSNotSupportedException();
    }

    private sealed class Output(int channel)
    {
        // Send at most limit + 1 byte; the Worker uses the extra byte as a truncation bit.
        private int remaining = Limit + 1;
        private readonly byte[] scratch = new byte[4096];

        public void Line(string value)
        {
            Emit(value);
            Emit("\n");
        }

        public void Emit(string value)
        {
            if (string.IsNullOrEmpty(value) || remaining == 0) return;
            var encoder = Utf8.GetEncoder();
            ReadOnlySpan<char> chars = value;
            while (!chars.IsEmpty && remaining > 0)
            {
                encoder.Convert(chars, scratch, true, out int used, out int length, out _);
                length = Math.Min(remaining, length);
                remaining -= length;
                chars = chars[used..];
                Write(channel, scratch.AsSpan(0, length).ToArray());
            }
        }
    }
}
