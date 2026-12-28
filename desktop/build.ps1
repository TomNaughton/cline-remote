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
Add-Type -AssemblyName System.Drawing
$image = [Drawing.Bitmap]::new(64,64)
$g = [Drawing.Graphics]::FromImage($image)
$g.Clear([Drawing.Color]::FromArgb(14,145,213))
$g.TextRenderingHint = [Drawing.Text.TextRenderingHint]::AntiAliasGridFit
$font = [Drawing.Font]::new("Segoe UI",34,[Drawing.FontStyle]::Bold)
$g.DrawString('C',$font,[Drawing.Brushes]::White,10,0)
$icon = [Drawing.Icon]::FromHandle($image.GetHicon())
$stream = [IO.File]::Create("$PSScriptRoot\dist\cline.ico")
try { $icon.Save($stream) } finally { $stream.Dispose(); $icon.Dispose(); $font.Dispose(); $g.Dispose(); $image.Dispose() }
$iscc = "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe"
if (!(Test-Path $iscc)) { $iscc = (Get-Command ISCC.exe).Source }
Invoke-BuildTool $iscc @('/Q',"/DBuildId=$([DateTime]::UtcNow.ToString('yyyyMMddHHmmss'))",'setup.iss')
Get-Item dist/ClineRemote-Setup-x64.exe
} finally {
    Pop-Location
    $env:Path = $previousPath
}
