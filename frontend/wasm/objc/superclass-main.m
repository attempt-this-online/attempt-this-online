
#include <objc/runtime.h>
#include <stdio.h>
__attribute__((objc_root_class))
@interface Parent { Class isa; }
+ (int)base;
- (int)increment:(int)value;
@end

@interface Child : Parent
@end
@implementation Child
+ (int)base { return [super base] + 1; }
- (int)increment:(int)value { return [super increment:value] + 1; }
@end
int main(void) {
  Child *object = (Child *)class_createInstance(objc_getClass("Child"), 0);
  if (!object || [Child base] != 21 || [Parent base] != 20) return 1;
  if ([object increment:40] != 42) return 2;
  object_dispose(object);
  puts("GCC Objective-C superclass dispatch OK");
  return 0;
}
