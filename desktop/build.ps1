param([switch]$SkipStage)
$ErrorActionPreference = 'Stop'
$previousPath = $env:Path
Push-Location $PSScriptRoot
try {
$env:Path="$HOME\.cargo\bin;$env:Path"
function Invoke-BuildTool($tool, [string[]]$arguments) {
    & $tool @arguments
    if ($LASTEXITCODE -ne 0) { throw "$tool failed with $LASTEXITCODE" }
}
if (!$SkipStage) {
    Push-Location ..
    try {
        Invoke-BuildTool npm.cmd @('run','build')
        Invoke-BuildTool node @('desktop/stage.mjs')
    } finally { Pop-Location }
}
Invoke-BuildTool cargo @('build','--release','--locked')
Copy-Item target/release/cline-remote.exe dist/
Copy-Item cline.ico dist/
# Inno Setup uses a separate bitmap in the wizard header.
Add-Type -AssemblyName System.Drawing
$robot = [Drawing.Icon]::new("$PSScriptRoot\cline.ico", 128, 128)
$header = [Drawing.Bitmap]::new(164, 164, [Drawing.Imaging.PixelFormat]::Format24bppRgb)
$graphics = [Drawing.Graphics]::FromImage($header)
try {
    $graphics.Clear([Drawing.ColorTranslator]::FromHtml('#050b16'))
    $graphics.DrawIcon($robot, 18, 18)
    $header.Save("$PSScriptRoot\dist\wizard-bot.bmp", [Drawing.Imaging.ImageFormat]::Bmp)
} finally {
    $graphics.Dispose()
    $header.Dispose()
    $robot.Dispose()
}
$iscc = "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe"
if (!(Test-Path $iscc)) { $iscc = (Get-Command ISCC.exe).Source }
Invoke-BuildTool $iscc @('/Q',"/DBuildId=$([DateTime]::UtcNow.ToString('yyyyMMddHHmmss'))",'setup.iss')
Get-Item dist/ClineRemote-Setup-x64.exe
} finally {
    Pop-Location
    $env:Path = $previousPath
}
