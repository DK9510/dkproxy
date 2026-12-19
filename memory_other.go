//go:build !windows

package main

import (
	"os"
	"runtime"
	"strconv"
	"strings"
)

// memoryUsageMB reports the resident memory of this process and total physical memory where the
// OS exposes it through procfs (Linux). Other Unixes fall back to Go runtime memory and total 0.
func memoryUsageMB() (appMB, totalMB int) {
	if b, err := os.ReadFile("/proc/self/statm"); err == nil {
		fields := strings.Fields(string(b))
		if len(fields) >= 2 {
			if pages, perr := strconv.ParseInt(fields[1], 10, 64); perr == nil {
				appMB = int(pages * int64(os.Getpagesize()) / (1024 * 1024))
			}
		}
	}
	if appMB <= 0 {
		var st runtime.MemStats
		runtime.ReadMemStats(&st)
		appMB = int(st.Sys / (1024 * 1024))
	}
	if b, err := os.ReadFile("/proc/meminfo"); err == nil {
		for _, line := range strings.Split(string(b), "\n") {
			if strings.HasPrefix(line, "MemTotal:") {
				f := strings.Fields(line)
				if len(f) >= 2 {
					if kb, perr := strconv.ParseInt(f[1], 10, 64); perr == nil {
						totalMB = int(kb / 1024)
					}
				}
				break
			}
		}
	}
	return appMB, totalMB
}
