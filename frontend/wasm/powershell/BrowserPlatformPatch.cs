using System.Linq;
using Mono.Cecil;
using Mono.Cecil.Cil;
var m = ModuleDefinition.ReadModule(args[0]);
var app = m.GetType("System.Management.Automation.Utils").Methods.Single(x => x.Name == "GetApplicationBase");
void Set(MethodDefinition method, params Instruction[] instructions) {
    method.Body = new Mono.Cecil.Cil.MethodBody(method);
    foreach(var i in instructions) method.Body.Instructions.Add(i);
}
Set(app, Instruction.Create(OpCodes.Ldstr, "/opt/powershell"), Instruction.Create(OpCodes.Ret));
var logProvider = m.GetType("System.Management.Automation.MshLog").Methods.Single(x => x.Name == "CreateLogProvider");
var constructor = (MethodReference)logProvider.Body.Instructions.First(x => x.OpCode == OpCodes.Newobj).Operand;
Set(logProvider, Instruction.Create(OpCodes.Newobj, constructor), Instruction.Create(OpCodes.Ret));
var fixedVariables = m.GetType("System.Management.Automation.SessionStateInternal").Methods.Single(x => x.Name == "InitializeFixedVariables");
var getCurrentProcess = fixedVariables.Body.Instructions.Single(x => x.Operand is MethodReference r && r.Name == "GetCurrentProcess");
getCurrentProcess.OpCode = OpCodes.Ldnull;
getCurrentProcess.Operand = null;
var getId = fixedVariables.Body.Instructions.Single(x => x.Operand is MethodReference r && r.DeclaringType.FullName == "System.Diagnostics.Process" && r.Name == "get_Id");
getId.Previous.OpCode = OpCodes.Nop;
getId.Previous.Operand = null;
getId.OpCode = OpCodes.Ldc_I4_1;
getId.Operand = null;
// The Linux ETW adapter calls the same unsupported libpsl-native syslog backend.
foreach (var trace in m.GetType("System.Management.Automation.Tracing.PSEtwLog").Methods)
{
    if (trace.ReturnType.MetadataType != MetadataType.Void || trace.Parameters.Any(p => p.IsOut))
        throw new System.NotSupportedException("Unexpected PowerShell trace API: " + trace.FullName);
    Set(trace, Instruction.Create(OpCodes.Ret));
}

m.Attributes |= ModuleAttributes.ILOnly;
m.Attributes &= ~ModuleAttributes.StrongNameSigned;
m.Write(args[1]);
// PSObject references CimInstance even in a runspace with no CIM commands. Keep
// those types for the engine, but do not generate Wasm/native callback bridges.
using var cim = ModuleDefinition.ReadModule(args[2]);
foreach (var type in cim.GetTypes())
    for (int i = type.CustomAttributes.Count - 1; i >= 0; --i)
        if (type.CustomAttributes[i].AttributeType.FullName == "System.Runtime.InteropServices.UnmanagedFunctionPointerAttribute")
            type.CustomAttributes.RemoveAt(i);
cim.Attributes |= ModuleAttributes.ILOnly;
cim.Attributes &= ~ModuleAttributes.StrongNameSigned;
cim.Write(args[3]);
