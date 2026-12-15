import java.io.DataInputStream;
import java.io.FileInputStream;
import java.lang.reflect.InvocationTargetException;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;

/** JavaBox invokes this class by name. Program arguments use a dedicated file, not stdin. */
public final class CompileServer {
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
            System.setProperty("kotlin.home","/usr/share/kotlin");
            String cp = "/usr/share/kotlin/lib/kotlin-runner.jar";
            var urls = new java.util.ArrayList<URL>();
            for(String s : cp.split(":")) urls.add(Path.of(s).toUri().toURL());
            var loader = new URLClassLoader(urls.toArray(URL[]::new));
            System.setProperty("java.class.path",cp);
            Thread.currentThread().setContextClassLoader(loader);
            var main = Class.forName("org.jetbrains.kotlin.runner.Main", true, loader).getMethod("main", String[].class);
            main.invoke(null, (Object) args);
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
