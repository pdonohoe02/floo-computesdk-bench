// Times fs-io's LIKE scan on /tmp/l.db (scan-like.js makes it): scan-sqlite LABEL [ssbd]. ssbd disables speculative store bypass for itself.
#include "sqlite3.h"
#include <stdio.h>
#include <time.h>
#include <sys/resource.h>
#include <sys/prctl.h>
static double n(){struct timespec t;clock_gettime(CLOCK_MONOTONIC,&t);return t.tv_sec*1e3+t.tv_nsec/1e6;}
int main(int c,char**v){if(c>2)prctl(53,0,4,0,0);sqlite3*d;sqlite3_open("/tmp/l.db",&d);sqlite3_exec(d,"PRAGMA journal_mode=WAL;PRAGMA cache_size=-8000",0,0,0);sqlite3_stmt*s;sqlite3_prepare_v2(d,"SELECT * FROM bench WHERE name LIKE ? LIMIT 50",-1,&s,0);
for(int k=0;k<3;k++){struct rusage a,b;getrusage(0,&a);double t=n();for(int i=600;i<700;i++){char p[20];int l=snprintf(p,20,"item_%d%%",i);sqlite3_bind_text(s,1,p,l,SQLITE_TRANSIENT);while(sqlite3_step(s)==SQLITE_ROW);sqlite3_reset(s);}getrusage(0,&b);
if(k)printf("%s wall=%.0f user=%.0f\n",v[1],n()-t,(b.ru_utime.tv_sec-a.ru_utime.tv_sec)*1e3+(b.ru_utime.tv_usec-a.ru_utime.tv_usec)/1e3);}}
