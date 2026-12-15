import java.io.*;
import java.lang.reflect.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.*;
import java.util.jar.JarFile;
import javax.lang.model.element.TypeElement;
import javax.tools.*;
import com.sun.source.tree.ClassTree;
import com.sun.source.util.JavacTask;
import com.sun.source.util.TreePath;
import com.sun.source.util.Trees;

/** JavaBox invokes this class by name. This is a one-shot launcher, not a stdin protocol. */
public final class CompileServer {
    private static String readString(DataInputStream in) throws IOException {
        return new String(in.readNBytes(in.readInt()), StandardCharsets.UTF_8);
    }

    private static String[] readArray(DataInputStream in) throws IOException {
        String[] result = new String[in.readInt()];
        for (int i = 0; i < result.length; i++) result[i] = readString(in);
        return result;
    }

    public static void main(String[] ignored) {
        int status = 0;
        try (var config = new DataInputStream(new FileInputStream("/opt/ato/request"))) {
            String language = readString(config);
            String[] options = readArray(config);
            String[] args = readArray(config);
            switch (language) {
                case "java" -> status = launchSource(options, args);
                case "quipu" -> launchJar("/opt/quipu.jar", args);
                case "apl_dzaima" -> launchJar("/opt/APL.jar", args);
                default -> throw new IllegalArgumentException("Unknown JVM language " + language);
            }
        } catch (Throwable err) {
            Throwable cause = err instanceof InvocationTargetException ? err.getCause() : err;
            cause.printStackTrace(System.err);
            status = 1;
        }
        System.out.flush();
        System.err.flush();
        // The prebuilt VM can deadlock in orderly shutdown while joining its helper
        // threads. Its embedding is disposable: finish normal returns via native halt.
        Runtime.getRuntime().halt(status);
    }

    private static final class Source extends SimpleJavaFileObject {
        final String text;
        Source(File path, String text) {
            super(path.toURI(), Kind.SOURCE);
            this.text = text;
        }
        @Override public CharSequence getCharContent(boolean ignoreErrors) { return text; }
        // Unlike javac CLI, source-file launching doesn't require the first type to match
        // the input file's basename, even if the type is public.
        @Override public boolean isNameCompatible(String name, Kind kind) { return kind == Kind.SOURCE; }
    }

    private static final class ClassBytes extends SimpleJavaFileObject {
        final ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        ClassBytes(String name) {
            super(URI.create("memory:///" + name.replace('.', '/') + Kind.CLASS.extension), Kind.CLASS);
        }
        @Override public OutputStream openOutputStream() { return bytes; }
    }

    private static final class OutputFiles extends ForwardingJavaFileManager<StandardJavaFileManager> {
        final Map<String, ClassBytes> classes = new HashMap<>();
        OutputFiles(StandardJavaFileManager underlying) { super(underlying); }
        @Override public JavaFileObject getJavaFileForOutput(Location location, String name,
                JavaFileObject.Kind kind, FileObject sibling) throws IOException {
            if (kind != JavaFileObject.Kind.CLASS) return super.getJavaFileForOutput(location, name, kind, sibling);
            var file = new ClassBytes(name);
            classes.put(name, file);
            return file;
        }
    }

    private static final class SourceLoader extends ClassLoader {
        final Map<String, ClassBytes> classes;
        SourceLoader(Map<String, ClassBytes> classes) { this.classes = classes; }
        @Override protected Class<?> loadClass(String name, boolean resolve) throws ClassNotFoundException {
            if (!classes.containsKey(name)) return super.loadClass(name, resolve);
            synchronized (getClassLoadingLock(name)) {
                Class<?> klass = findLoadedClass(name);
                if (klass == null) {
                    byte[] data = classes.get(name).bytes.toByteArray();
                    klass = defineClass(name, data, 0, data.length);
                }
                if (resolve) resolveClass(klass);
                return klass;
            }
        }
    }

    private static int launchSource(String[] options, String[] args) throws Throwable {
        var compiler = ToolProvider.getSystemJavaCompiler();
        var diagnostics = new DiagnosticCollector<JavaFileObject>();
        var path = new File(args[0]);
        final String source;
        try (var in = new FileInputStream(path)) {
            source = StandardCharsets.UTF_8.newDecoder().decode(java.nio.ByteBuffer.wrap(in.readAllBytes())).toString();
        }
        var flags = new ArrayList<>(List.of("-proc:none"));
        for (int i = 0; i < options.length; i++) {
            String option = options[i];
            if (option.equals("--source")) {
                Collections.addAll(flags, "--release", options[++i]);
            } else {
                int equals = option.indexOf('=');
                String key = equals < 0 ? option.substring(2) : option.substring(2, equals);
                System.setProperty(key, equals < 0 ? "" : option.substring(equals + 1));
            }
        }
        try (var output = new OutputFiles(compiler.getStandardFileManager(diagnostics, null, StandardCharsets.UTF_8))) {
            var task = (JavacTask) compiler.getTask(null, output, diagnostics, flags, null, List.of(new Source(path, source)));
            var unit = task.parse().iterator().next();
            var first = unit.getTypeDecls().stream().filter(ClassTree.class::isInstance).findFirst();
            task.analyze();
            var entry = first.map(decl -> Trees.instance(task).getElement(TreePath.getPath(unit, decl)))
                .filter(TypeElement.class::isInstance).map(TypeElement.class::cast)
                .map(type -> task.getElements().getBinaryName(type).toString());
            task.generate();
            boolean failed = false;
            for (var diagnostic : diagnostics.getDiagnostics()) {
                System.err.println(diagnostic);
                failed |= diagnostic.getKind() == Diagnostic.Kind.ERROR;
            }
            if (failed) return 1;
            if (entry.isEmpty()) {
                System.err.println("error: no class declared in " + path);
                return 1;
            }
            var loader = new SourceLoader(output.classes);
            var klass = Class.forName(entry.get(), true, loader);
            var main = klass.getDeclaredMethod("main", String[].class);
            if (!Modifier.isPublic(main.getModifiers()) || !Modifier.isStatic(main.getModifiers()) || main.getReturnType() != void.class) {
                System.err.println("error: main method must be public static void in " + entry.get());
                return 1;
            }
            main.setAccessible(true);
            main.invoke(null, (Object) Arrays.copyOfRange(args, 1, args.length));
            return 0;
        }
    }

    private static void launchJar(String path, String[] args) throws Exception {
        final String mainClass;
        try (var jar = new JarFile(path)) {
            mainClass = jar.getManifest().getMainAttributes().getValue("Main-Class");
        }
        // Keep the loader alive for shutdown hooks and Java threads until this VM exits.
        var loader = new URLClassLoader(new URL[]{Path.of(path).toUri().toURL()});
        Thread.currentThread().setContextClassLoader(loader);
        var main = Class.forName(mainClass, true, loader).getMethod("main", String[].class);
        main.invoke(null, (Object) args);
    }
}
