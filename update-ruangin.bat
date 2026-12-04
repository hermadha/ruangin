@echo off
title Ruangin Updater
echo [INFO] Memperbarui Ruangin ke versi native terbaru...
echo [INFO] Mengunduh binary terbaru dari GitHub repository...

powershell -Command "& { ^
    $url = 'https://github.com/crmne/zapfast/releases/download/v0.21.3/zapfast-v0.21.3-x86_64-pc-windows-msvc.zip'; ^
    $zip = '$env:TEMP\zapfast.zip'; ^
    $extract = '$env:TEMP\zapfast_extract'; ^
    Write-Host 'Downloading...'; ^
    Invoke-WebRequest -Uri $url -OutFile $zip; ^
    Write-Host 'Extracting...'; ^
    Expand-Archive -Path $zip -DestinationPath $extract -Force; ^
    Copy-Item -Path '$extract\zapfast-v0.21.3-x86_64-pc-windows-msvc\zapfast.exe' -Destination 'ruangin.exe' -Force; ^
    Write-Host 'Update complete!'; ^
}"

echo [INFO] Selesai! Ruangin berhasil diperbarui.
pause
