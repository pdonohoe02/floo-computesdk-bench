#!/bin/bash
# The OS-capabilities preflight on the sandbox as made (FLOO_PRESET / FLOO_DOCKER_DEFAULT pick its image).
bash /root/docker-preflight.sh -v 2>&1 | grep -E '^(WARN|FAIL|== Summary)|functional: docker|found: dockerd'
df -h / | tail -1; du -sh /usr/local/bin 2>/dev/null
