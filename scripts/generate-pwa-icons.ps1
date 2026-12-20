# After replacing docs/assets/logo.png, run with the next version number:
# powershell -File scripts/generate-pwa-icons.ps1 -Version 3
param([Parameter(Mandatory)][ValidateRange(2, 999999)][int]$Version)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$docs = (Resolve-Path "$PSScriptRoot/../docs").Path
$logo = [Drawing.Bitmap]::FromFile("$docs/assets/logo.png")

function Write-AppIcon([string]$Name, [int]$Size, [bool]$Opaque) {
    $bitmap = [Drawing.Bitmap]::new($Size, $Size)
    $graphics = [Drawing.Graphics]::FromImage($bitmap)
    try {
        if ($Opaque) {
            # Extend the logo background through the transparent corners.
            $graphics.Clear($logo.GetPixel(256, 16))
        }
        $graphics.InterpolationMode = 'HighQualityBicubic'
        $graphics.PixelOffsetMode = 'Half'
        $graphics.DrawImage($logo, 0, 0, $Size, $Size)
        $bitmap.Save("$docs/assets/$Name-$Size-v$Version.png", [Drawing.Imaging.ImageFormat]::Png)
    } finally {
        $graphics.Dispose()
        $bitmap.Dispose()
    }
}

try {
    if ($logo.Width -ne 512 -or $logo.Height -ne 512) { throw 'Expected a 512x512 logo.png' }
    Write-AppIcon 'icon' 192 $false
    Write-AppIcon 'icon' 512 $false
    Write-AppIcon 'icon-maskable' 512 $true
    Write-AppIcon 'apple-touch-icon' 180 $true
} finally {
    $logo.Dispose()
}

foreach ($file in 'index.html', 'manifest.webmanifest', 'sw.js') {
    $path = Join-Path $docs $file
    $source = [IO.File]::ReadAllText($path)
    $updated = $source -replace '(assets/(?:icon|icon-maskable|apple-touch-icon)-\d+-v)\d+(?=\.png)', ('${1}' + $Version)
    $updated = $updated -replace 'sakuradio-pwa-v\d+', "sakuradio-pwa-v$Version"
    if ($updated -cne $source) {
        [IO.File]::WriteAllText($path, $updated, [Text.UTF8Encoding]::new($false))
    }
}
