import scala.concurrent.ExecutionContext
import scala.scalajs.concurrent.JSExecutionContext
import scala.scalajs.js
import scala.scalajs.js.JSConverters.*
import scala.scalajs.js.annotation.JSExportTopLevel
import scala.scalajs.js.typedarray.{Int8Array, Uint8Array}
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import org.scalajs.ir.{OriginalName, Position, Serializers, Version}
import org.scalajs.ir.Names.*
import org.scalajs.ir.Trees.*
import org.scalajs.ir.Types.*
import org.scalajs.linker.interface.{ModuleInitializer, ModuleKind, StandardConfig}
import org.scalajs.linker.standard.MemIRFileImpl
import org.scalajs.linker.{MemOutputDirectory, StandardImpl}
import org.scalajs.logging.NullLogger

object AtoPinnedLinker:
  trait Input extends js.Object:
    val path: String
    val bytes: Uint8Array
  private given ExecutionContext = JSExecutionContext.queue
  @JSExportTopLevel("linkAtoMain")
  def apply(inputs: js.Array[Input], guest: js.Array[Input], main: String, argv: js.Array[String]): js.Promise[js.Object] =
    val config = StandardConfig().withCheckIR(true).withBatchMode(true).withSourceMap(false).withModuleKind(ModuleKind.ESModule)
    def bytes(x: Input): Array[Byte] = new Int8Array(x.bytes.buffer, x.bytes.byteOffset, x.bytes.byteLength).toArray
    val owner = ClassName(main)
    val argvRef = ArrayTypeRef(ClassRef(ClassName("java.lang.String")), 1)
    val mainName = MethodName("main", List(argvRef), VoidRef)
    val target = guest.toSeq.filter(_.path.endsWith("/" + main.replace('.', '/') + ".sjsir"))
    require(target.size == 1, "missing or ambiguous genuine guest main class IR")
    val targetClass = Serializers.deserialize(ByteBuffer.wrap(bytes(target.head)))
    require(targetClass.name.name == owner && targetClass.methods.count(m =>
      m.methodName == mainName && m.flags.namespace == MemberNamespace.PublicStatic && m.body.nonEmpty) == 1,
      "expected genuine public static void main(String[])")
    val thunkInputs = inputs.toSeq.filter(_.path.endsWith("/AtoCallUser$.sjsir"))
    require(thunkInputs.size == 1, "missing or ambiguous linker-owned thunk")
    val template = thunkInputs.head
    val thunk = Serializers.deserialize(ByteBuffer.wrap(bytes(template)))
    require(thunk.name.name == ClassName("AtoCallUser$"), "wrong linker-owned template class")
    val dispatch = MethodName("dispatch", List(argvRef), VoidRef)
    require(thunk.methods.count(m => m.methodName == dispatch && m.flags.namespace == MemberNamespace.Public && m.args.size == 1 && m.body.nonEmpty) == 1,
      "wrong linker-owned dispatch descriptor")
    val specialized = thunk.methods.map { m =>
      if m.methodName != dispatch then m
      else
        given Position = m.pos
        val call = ApplyStatic(ApplyFlags.empty, owner, MethodIdent(mainName), List(m.args.head.ref))(VoidType)
        MethodDef(m.flags, m.name, m.originalName, m.args, m.resultType, Some(call))(m.optimizerHints, Version.Unversioned)
    }
    given Position = thunk.pos
    val emitted = ClassDef(thunk.name, thunk.originalName, thunk.kind, thunk.jsClassCaptures, thunk.superClass, thunk.interfaces,
      thunk.jsSuperClass, thunk.jsNativeLoadSpec, thunk.fields, specialized, thunk.jsConstructor, thunk.jsMethodProps, thunk.jsNativeMembers,
      thunk.topLevelExportDefs)(thunk.optimizerHints)
    val buffer = new ByteArrayOutputStream()
    Serializers.serialize(buffer, emitted)
    val ir = (inputs.toSeq.filterNot(_.path == template.path) ++ guest.toSeq).map { x =>
      new MemIRFileImpl(x.path, Version.fromLong(0L), bytes(x))
    } :+ new MemIRFileImpl(template.path, Version.Unversioned, buffer.toByteArray())
    val initializers = Seq(ModuleInitializer.mainMethodWithArgs("AtoByteStreams", "main", argv.toList))
    val out = MemOutputDirectory()
    StandardImpl.linker(config).link(ir, initializers, out, NullLogger).map { report =>
      val module = report.publicModules.head
      val jsCode = out.content(module.jsFileName).getOrElse(throw new IllegalStateException("missing linked program"))
      val bytes = new Int8Array(jsCode.length)
      var i = 0
      while i < jsCode.length do
        bytes(i) = jsCode(i)
        i += 1
      js.Dynamic.literal(code = new Uint8Array(bytes.buffer)).asInstanceOf[js.Object]
    }.toJSPromise
