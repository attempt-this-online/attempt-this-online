// Run against the pinned legacy stage (see ../README.md). No user code is executed.
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import org.jetbrains.kotlin.cli.jvm.K2JVMCompiler;
import org.jetbrains.kotlin.cli.common.arguments.K2JVMCompilerArguments;

public final class LegacyArgumentsTest {
    private static void compare(List<String> literal, List<String> expectedParsed) throws Exception {
        var compiler = new K2JVMCompiler();
        var flags = new ArrayList<>(List.of("-Xno-optimize", "-jvm-target", "1.8", "-script", "--"));
        flags.addAll(literal);
        var parsed = compiler.createArguments();
        compiler.parseArguments(flags.toArray(String[]::new), parsed);
        var direct = (K2JVMCompilerArguments) CompileServer.settings(compiler, literal.toArray(String[]::new));
        if (!direct.getFreeArgs().equals(literal) || !parsed.getFreeArgs().equals(expectedParsed)) {
            throw new AssertionError("Unexpected script path/argv");
        }
        for (Method method : direct.getClass().getMethods()) {
            String name = method.getName();
            if (Modifier.isStatic(method.getModifiers()) || method.getParameterCount() != 0
                    || !(name.startsWith("get") || name.startsWith("is")) || name.equals("getFreeArgs")) continue;
            if (!Objects.deepEquals(method.invoke(parsed), method.invoke(direct))) throw new AssertionError(name);
        }
    }

    public static void main(String[] args) throws Exception {
        String file = "/ATO/code.kts";
        for (var argv : List.of(List.of(file), List.of(file, "21", "", "λ"),
                List.of(file, "--help", "-", "--", "-script", "white space", "@literal"))) {
            compare(argv, argv);
        }
        // Unlike the CLI preprocessor, the argument API passes this string literally after the path.
        var argfile = Files.createTempFile("legacy-argv-", ".txt");
        try {
            Files.writeString(argfile, "expanded\n");
            compare(List.of(file, "-Xargfile=" + argfile), List.of(file, "expanded"));
        } finally {
            Files.delete(argfile);
        }
        System.out.println("ok legacy Kotlin settings and literal script argv");
    }
}
