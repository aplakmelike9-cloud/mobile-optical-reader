@echo off
title Optik Okuma sunucusunu durdur
powershell -NoProfile -Command "$c = Get-NetTCPConnection -State Listen -LocalPort 8080 -ErrorAction SilentlyContinue | Select-Object -First 1; $p = if ($c) { Get-CimInstance Win32_Process -Filter ('ProcessId=' + $c.OwningProcess) }; if ($p -and $p.Name -like 'python*' -and $p.CommandLine -like '*server.py*') { Stop-Process -Id $p.ProcessId -Force; 'Sunucu durduruldu.' } else { 'Calisan sunucu bulunamadi.' }"
timeout /t 3 >nul
