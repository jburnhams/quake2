/* The float trig the rerelease game calls (sinf, cosf, atan2f), as the correctly rounded float of
 * the double function. glibc's own sinf and cosf differ from that in the last bit for about one
 * input in forty, and pick an FMA variant on CPUs that have it, so the oracle's answers would
 * depend on the machine; the TS game computes Math.fround(Math.sin(x)), which these match.
 * Defined in the executable, they take the place of libm's for every caller in the game.
 * Built with -fno-builtin so the compiler does not turn (float)sin(x) back into sinf(x). */
#include <math.h>

float sinf(float x) { return (float)sin((double)x); }
float cosf(float x) { return (float)cos((double)x); }
float atan2f(float y, float x) { return (float)atan2((double)y, (double)x); }
