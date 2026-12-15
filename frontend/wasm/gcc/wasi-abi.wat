(module
  (import "env" "__stack_pointer" (global $stack (mut i32)))
  (import "env" "memory" (memory 0))
  (import "env" "__indirect_function_table" (table 0 funcref))
  (func $main (@sym (name "__main_void")) (result i32) i32.const 0))
