#include <stdio.h>
#include <stdlib.h>
#include <objc/runtime.h>

#ifdef __cplusplus
template <class T> static T plus_one(T n) { return n + 1; }
#else
static int plus_one(int n) { return n + 1; }
#endif

__attribute__((objc_root_class))
@interface Counter { Class isa; }
+ (void)load;
+ (void)initialize;
+ (int)base;
- (id)identity:(int)value;
- (double)scaled:(double)value offset:(int)offset;
- (void)touch:(int)value;
@end

static int effects, invocations, loaded, initialized;
static Counter *volatile nil_receiver;
@implementation Counter
+ (void)load { ++loaded; }
+ (void)initialize { ++initialized; }
+ (int)base { return plus_one(19); }
- (id)identity:(int)value { invocations += value; return self; }
- (double)scaled:(double)value offset:(int)offset { return value * 2 + offset; }
- (void)touch:(int)value { invocations += value; }
@end

static Counter *receiver(Counter *p) { ++effects; return p; }
static int argument(void) { ++effects; return 3; }

int main(void) {
  Counter *object = (Counter *)class_createInstance(objc_getClass("Counter"), 0);
  if (!object || loaded != 1 || [(id)objc_getClass("Counter") base] != 20
      || initialized != 1) return 1;
  if ([receiver(object) identity:argument()] != object) return 2;
  if ([receiver(object) scaled:1.75 offset:argument()] != 6.5) return 3;
  [receiver(object) touch:argument()];
  if ([receiver(nil_receiver) identity:argument()] != nil) return 4;
  if ([receiver(nil_receiver) scaled:1.75 offset:argument()] != 0.0) return 5;
  [receiver(nil_receiver) touch:argument()];
  object_dispose(object);
  if (effects != 12 || invocations != 6) return 6;
  puts("GCC Objective-C dispatch and typed nil OK");
  return 0;
}
