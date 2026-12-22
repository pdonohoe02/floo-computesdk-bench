#define _GNU_SOURCE
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#include <fcntl.h>
#include <stdint.h>
#include <sys/mman.h>
#include <sys/syscall.h>
static double now(){struct timespec t;clock_gettime(CLOCK_MONOTONIC,&t);return t.tv_sec*1e9+t.tv_nsec;}
static double chase(size_t mb,int huge){size_t n=mb<<20;char*b=aligned_alloc(2<<20,n);madvise(b,n,huge?MADV_HUGEPAGE:MADV_NOHUGEPAGE);
 size_t c=n/64;uint32_t*o=malloc(c*4);for(size_t i=0;i<c;i++)o[i]=i;uint64_t s=88172645463325252ull;
 for(size_t i=c-1;i>0;i--){s^=s<<13;s^=s>>7;s^=s<<17;size_t j=s%i;uint32_t t=o[i];o[i]=o[j];o[j]=t;}
 for(size_t i=0;i<c;i++)*(void**)(b+(size_t)o[i]*64)=b+(size_t)o[(i+1)%c]*64;
 void**p=(void**)b;long N=4000000;double t=now();for(long i=0;i<N;i++)p=*p;t=(now()-t)/N;if(!p)puts("");free(o);free(b);return t;}
int main(){double t=now();uint64_t x=1;long N=1000000000;
 N=300000000;for(long i=0;i<N/10;i++)__asm__ volatile("imul $3,%0,%0\nimul $3,%0,%0\nimul $3,%0,%0\nimul $3,%0,%0\nimul $3,%0,%0\nimul $3,%0,%0\nimul $3,%0,%0\nimul $3,%0,%0\nimul $3,%0,%0\nimul $3,%0,%0\n":"+r"(x));
 printf("clock_ghz=%.2f\n",3*N/(now()-t));
 t=now();for(int i=0;i<1000000;i++)syscall(SYS_getppid);printf("syscall_ns=%.0f\n",(now()-t)/1e6);
 size_t sz=32<<20;char*b=aligned_alloc(4096,sz);memset(b,7,sz);int f=open("/tmp/mic",O_RDWR|O_CREAT|O_TRUNC,0600);if(write(f,b,sz)!=(ssize_t)sz)return 1;fsync(f);
 char*d=aligned_alloc(4096,8<<20);memset(d,1,8<<20);
 t=now();for(int i=0;i<500000;i++)pread(f,d,4096,0);printf("pread4k_hot_ns=%.0f\n",(now()-t)/5e5);
 t=now();for(int i=0;i<500000;i++)pread(f,d+(i%2048)*4096L,4096,(i%8192)*4096L);printf("pread4k_32mb_ns=%.0f\n",(now()-t)/5e5);
 t=now();for(int i=0;i<500000;i++)pread(f,d+(i%2048)*4096L,1,(i%8192)*4096L);printf("pread1b_32mb_ns=%.0f\n",(now()-t)/5e5);
 t=now();for(int i=0;i<500000;i++)memcpy(d+(i%2048)*4096L,b+(i%8192)*4096L,4096);printf("memcpy4k_32mb_ns=%.0f\n",(now()-t)/5e5);
 unlink("/tmp/mic");
 int m[]={1,8,32,128};for(int h=0;h<2;h++)for(int i=0;i<4;i++)printf("chase_%dmb_%s_ns=%.1f\n",m[i],h?"huge":"4k",chase(m[i],h));}
