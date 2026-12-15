import java.io.{ByteArrayInputStream, OutputStream, PrintStream}
import scala.scalajs.js
import scala.scalajs.js.annotation.JSExportTopLevel
import scala.scalajs.js.typedarray.{Int8Array, Uint8Array}

object AtoByteStreams:
  private final class Sink extends OutputStream:
    private val buf = new Int8Array(131072)
    private var used = 0
    var truncated = false
    override def write(value: Int): Unit =
      if used == buf.length then truncated = true
      else
        buf(used) = value.toByte
        used += 1
    def bytes: Uint8Array = new Uint8Array(buf.buffer, 0, used)
  private val out = new Sink
  private val err = new Sink
  def main(args: Array[String]): Unit =
    val src = js.Dynamic.global.globalThis.__atoStdin.asInstanceOf[Uint8Array]
    val bytes = new Int8Array(src.buffer, src.byteOffset, src.byteLength).toArray
    System.setIn(new ByteArrayInputStream(bytes))
    System.setOut(new PrintStream(out, true, "UTF-8"))
    System.setErr(new PrintStream(err, true, "UTF-8"))
    val previousIn = Console.in
    val previousOut = Console.out
    val previousErr = Console.err
    val reader = new java.io.InputStreamReader(System.in, java.nio.charset.StandardCharsets.UTF_8)
    try
      Console.withIn(reader) {
        Console.withOut(System.out) {
          Console.withErr(System.err) {
            AtoCallUser.dispatch(args)
          }
        }
      }
    finally
      require((Console.in eq previousIn) && (Console.out eq previousOut) && (Console.err eq previousErr), "Console scope not restored")
  @JSExportTopLevel("atoSnapshot")
  def snapshot(): js.Object =
    js.Dynamic.literal(stdout=out.bytes,stderr=err.bytes,truncated=js.Array(out.truncated,err.truncated))

object AtoCallUser:
  def dispatch(args: Array[String]): Unit =
    throw new IllegalStateException("linker-owned thunk was not specialized")
