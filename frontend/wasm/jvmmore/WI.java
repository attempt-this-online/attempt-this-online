// JavaBox compatibility replacement for obfuscated SysArch, as shipped in Kamilalisp v0.3.0.1.
import java.io.File;
public final class WI {
    public static void a(AK env) {
        env.b("sh:path-sep", new AF(File.separator));
        env.b("sh:os-name", new AF(System.getProperty("os.name")));
        env.b("sh:os-arch", new AF(System.getProperty("os.arch")));
        env.b("sh:os-version", new AF(System.getProperty("os.version")));
        String javaHome = System.getProperty("java.home");
        env.b("sh:java-bin", new AF(javaHome + File.separator + "bin" + File.separator + "java"));
        env.b("sh:java-home", new AF(javaHome));
        env.b("sh:pid", new AF(String.valueOf(ProcessHandle.current().pid())));
    }
}
