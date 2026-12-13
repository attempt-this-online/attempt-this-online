import java.io.DataInputStream;
import java.io.FileInputStream;
import java.lang.reflect.InvocationTargetException;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;

/** JavaBox invokes this class by name. Program arguments use a dedicated file, not stdin. */
public final class CompileServer {
    static Object settings(Object compiler, String[] argv) throws Exception {
        var a = compiler.getClass().getMethod("createArguments").invoke(compiler);
        var type = a.getClass();
        type.getMethod("setScript", boolean.class).invoke(a, true);
        type.getMethod("setJvmTarget", String.class).invoke(a, "1.8");
        type.getMethod("setNoOptimize", boolean.class).invoke(a, true);
        type.getMethod("setFreeArgs", java.util.List.class).invoke(a, java.util.Arrays.asList(argv));
        return a;
    }
    static Object exec(Object compiler, String[] argv) throws Exception {
        var loader = compiler.getClass().getClassLoader();
        var common = "org.jetbrains.kotlin.cli.common.";
        var renderer = loader.loadClass(common + "messages.MessageRenderer");
        var collector = loader.loadClass(common + "messages.MessageCollector");
        var services = loader.loadClass("org.jetbrains.kotlin.config.Services");
        var messages = loader.loadClass(common + "messages.PrintingMessageCollector")
                .getConstructor(java.io.PrintStream.class, renderer, boolean.class)
                .newInstance(System.err, renderer.getField("PLAIN_RELATIVE_PATHS").get(null), false);
        var run = compiler.getClass().getMethod("exec", collector, services,
                loader.loadClass(common + "arguments.CommonToolArguments"));
        return run.invoke(compiler, messages, services.getField("EMPTY").get(null), settings(compiler, argv));
    }
    public static void main(String[] ignored) {
        int status = 0;
        try (var config = new DataInputStream(new FileInputStream("/opt/ato/arguments"))) {
            // The pinned JavaBox demo does not apply the supplied main arguments.
            System.setProperty("user.dir", "/ATO/context");
            System.setProperty("java.io.tmpdir", "/ATO/tmp");
            var args = new String[1 + config.readInt()];
            args[0] = "/ATO/code.kts";
            for (int i = 1; i < args.length; i++) {
                args[i] = new String(config.readNBytes(config.readInt()), StandardCharsets.UTF_8);
            }
            System.setProperty("kotlin.colors.enabled", "false");
            System.setProperty("kotlin.home", "/usr/share/kotlin");
            // Compiler first, to avoid repeatedly searching unrelated archives for compiler classes.
            String cp = String.join(":", java.util.List.of(
                "/usr/share/kotlin/lib/kotlin-compiler.jar",
                "/usr/share/kotlin/lib/kotlin-stdlib.jar",
                "/usr/share/kotlin/lib/kotlin-stdlib-jdk7.jar",
                "/usr/share/kotlin/lib/kotlin-stdlib-jdk8.jar",
                "/usr/share/kotlin/lib/kotlin-reflect.jar",
                "/usr/share/kotlin/lib/kotlin-script-runtime.jar",
                "/usr/share/kotlin/lib/annotations-13.0.jar"));
            var urls = new java.util.ArrayList<URL>();
            for (String s : cp.split(":")) urls.add(Path.of(s).toUri().toURL());
            var loader = new URLClassLoader(urls.toArray(URL[]::new));
            System.setProperty("java.class.path", cp);
            Thread.currentThread().setContextClassLoader(loader);
            var cli = Class.forName("org.jetbrains.kotlin.cli.jvm.K2JVMCompiler", true, loader);
            var exit = exec(cli.getConstructor().newInstance(), args);
            status = (int) exit.getClass().getMethod("getCode").invoke(exit);
        } catch (Throwable err) {
            Throwable cause = err instanceof InvocationTargetException ? err.getCause() : err;
            cause.printStackTrace(System.err);
            status = 1;
        }
        System.out.flush();
        System.err.flush();
        // JavaBox has a known shutdown-thread deadlock. Discard this VM without shutdown hooks.
        Runtime.getRuntime().halt(status);
    }
}
