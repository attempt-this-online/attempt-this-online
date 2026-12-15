import java.io.*;
import java.util.zip.*;
import jdk.internal.org.objectweb.asm.*;
import jdk.internal.org.objectweb.asm.commons.JSRInlinerAdapter;

/** Modernize old-format dependencies for a verifier-enabled OpenJDK Zero. JDK 21 build tool only. */
public final class FullFrames {
    private static byte[] reframe(byte[] bytes) {
        // Force classfile major 51 (Java 7) so HotSpot uses its built-in verifier.
        bytes[6] = 0;
        bytes[7] = 51;
        var reader = new ClassReader(bytes);
        var writer = new ClassWriter(ClassWriter.COMPUTE_FRAMES) {
            protected ClassLoader getClassLoader() { return FullFrames.class.getClassLoader(); }
        };
        reader.accept(new ClassVisitor(Opcodes.ASM8, writer) {
            public MethodVisitor visitMethod(int access, String name, String descriptor,
                                             String signature, String[] exceptions) {
                var method = super.visitMethod(access, name, descriptor, signature, exceptions);
                return new JSRInlinerAdapter(method, access, name, descriptor, signature, exceptions);
            }
        }, ClassReader.SKIP_FRAMES);
        return writer.toByteArray();
    }

    public static void main(String[] args) throws IOException {
        try (var in = new ZipInputStream(new FileInputStream(args[0]));
             var out = new ZipOutputStream(new FileOutputStream(args[1]))) {
            ZipEntry entry;
            while ((entry = in.getNextEntry()) != null) {
                var bytes = in.readAllBytes();
                if (entry.getName().endsWith(".class") && ((bytes[6] & 255) * 256 + (bytes[7] & 255)) < 51)
                    bytes = reframe(bytes);
                var target = new ZipEntry(entry.getName());
                target.setTimeLocal(java.time.LocalDateTime.of(2000, 1, 1, 0, 0));
                if (args.length == 3 && args[2].equals("--store")) {
                    // Trade transfer size for less work inflating compiler classes inside Wasm.
                    var crc = new CRC32();
                    crc.update(bytes);
                    target.setMethod(ZipEntry.STORED);
                    target.setSize(bytes.length);
                    target.setCrc(crc.getValue());
                }
                out.putNextEntry(target);
                out.write(bytes);
                out.closeEntry();
            }
        }
    }
}
