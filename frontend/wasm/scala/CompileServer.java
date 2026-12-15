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
            String cp = "/opt/scala/jline-3.21.0.jar:/opt/scala/jna-5.9.0.jar:/opt/scala/scala-compiler.jar:/opt/scala/scala-library.jar:/opt/scala/scala-reflect.jar:/opt/scala/scalap-2.13.8.jar";
            var args = new java.util.ArrayList<String>();
            args.addAll(java.util.List.of("-nc", "-save", "-d", "/ATO/tmp/script.jar", "-classpath", cp, "/ATO/code"));
            for (int count = config.readInt(); count > 0; count--) {
                args.add(new String(config.readNBytes(config.readInt()), StandardCharsets.UTF_8));
            }
            var urls = new java.util.ArrayList<URL>();
            for(String s : cp.split(":")) urls.add(Path.of(s).toUri().toURL());
            var loader = new URLClassLoader(urls.toArray(URL[]::new));
            System.setProperty("java.class.path",cp);
            Thread.currentThread().setContextClassLoader(loader);
            var main = Class.forName("scala.tools.nsc.MainGenericRunner", true, loader).getMethod("main", String[].class);
            main.invoke(null, (Object) args.toArray(String[]::new));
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
