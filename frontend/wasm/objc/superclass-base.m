
#include <objc/runtime.h>
#include <stdio.h>
__attribute__((objc_root_class))
@interface Parent { Class isa; }
+ (int)base;
- (int)increment:(int)value;
@end

@implementation Parent
+ (int)base { return 20; }
- (int)increment:(int)value { return value + 1; }
@end
