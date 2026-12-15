using System;
using System.IO;
using System.Text;
using System.Runtime.InteropServices.JavaScript;

namespace Ato;

public static partial class FunkyBrowser
{
    public static void Main() { }

    [JSImport("write", "ato")]
    internal static partial void Write(int channel, byte[] bytes);

    [JSExport]
    public static int Run(byte[] code, byte[] input, string[] options, string[] arguments)
    {
        Directory.CreateDirectory("/ATO/context");
        Directory.CreateDirectory("/ATO/tmp");
        File.WriteAllBytes("/ATO/code", code);
        File.WriteAllBytes("/ATO/input", input);
        File.WriteAllBytes("/ATO/options", NulSeparated(options));
        File.WriteAllBytes("/ATO/arguments", NulSeparated(arguments));
        Directory.SetCurrentDirectory("/ATO/context");
        using var stdout = new StreamWriter(new MessageStream(0), new UTF8Encoding(false), 4096);
        using var stderr = new StreamWriter(new MessageStream(1), new UTF8Encoding(false), 4096);
        Console.SetOut(stdout);
        Console.SetError(stderr);
        // Preserve the original runner order, including options preceding the source path.
        var argv = new string[options.Length + arguments.Length + 1];
        options.CopyTo(argv, 0);
        argv[options.Length] = "/ATO/code";
        arguments.CopyTo(argv, options.Length + 1);
        try
        {
            global::Funky.Executor.Main(argv);
            return 0;
        }
        catch (Exception exception)
        {
            // An unhandled exception in the Linux CLI aborts the process (128 + SIGABRT).
            // Browser .NET has different stack frames; do not pretend its trace is identical.
            stderr.WriteLine($"Unhandled exception. {exception}");
            return 134;
        }
    }

    private static byte[] NulSeparated(string[] args) =>
        Encoding.UTF8.GetBytes(args.Length == 0 ? "" : string.Join('\0', args) + "\0");

    private sealed class MessageStream(int channel) : Stream
    {
        public override bool CanRead => false;
        public override bool CanSeek => false;
        public override bool CanWrite => true;
        public override long Length => throw new NotSupportedException();
        public override long Position
        {
            get => throw new NotSupportedException();
            set => throw new NotSupportedException();
        }
        public override void Flush() { }
        public override int Read(byte[] buffer, int offset, int count) => throw new NotSupportedException();
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count)
        {
            if (count != 0) FunkyBrowser.Write(channel, buffer.AsSpan(offset, count).ToArray());
        }
    }
}
