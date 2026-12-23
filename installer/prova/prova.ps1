# Prova l'aggiornamento della regia su un Windows vero, con gli installer finti di prepara.mjs:
#  - lanciato come fa la regia ("--updated /S --force-run") l'installer mostra la finestra con la barra;
#  - va fino in fondo senza domande, riapre la regia con la versione nuova e si chiude;
#  - la prima installazione fa ancora le sue domande.
# Uso: prova.ps1 <cartella degli installer> <cartella delle immagini>
param([string]$Installer, [string]$Immagini)
$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force $Immagini | Out-Null
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -TypeDefinition @'
using System; using System.Text; using System.Runtime.InteropServices; using System.Collections.Generic;
public static class Finestre {
  delegate bool Cb(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(Cb c, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr p, Cb c, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  static string Testo(IntPtr h) { var s = new StringBuilder(300); GetWindowText(h, s, 300); return s.ToString(); }
  static string Classe(IntPtr h) { var s = new StringBuilder(300); GetClassName(h, s, 300); return s.ToString(); }
  // titoli delle finestre visibili che parlano della regia, con i testi e la barra (0-100) di quelle dell'installer
  public static string[] Elenco() {
    var r = new List<string>();
    EnumWindows((h, l) => {
      var t = Testo(h);
      if (!IsWindowVisible(h) || t.IndexOf("Radio Regia") < 0) return true;
      var c = Classe(h);
      if (c == "#32770") {
        var testi = new List<string>();
        EnumChildWindows(h, (f, x) => {
          if (!IsWindowVisible(f)) return true;
          if (Classe(f) == "msctls_progress32") {
            long max = (long)SendMessage(f, 0x0407, IntPtr.Zero, IntPtr.Zero), pos = (long)SendMessage(f, 0x0408, IntPtr.Zero, IntPtr.Zero);
            testi.Add("barra=" + (max > 0 ? pos * 100 / max : 0));
          } else if (Testo(f) != "") testi.Add(Testo(f));
          return true;
        }, IntPtr.Zero);
        t += " | " + string.Join(" | ", testi);
      }
      r.Add("[" + c + "] " + t);
      return true;
    }, IntPtr.Zero);
    return r.ToArray();
  }
}
'@
function Foto($nome) {
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $i = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($i)
  try { $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size); $i.Save("$Immagini/$nome.png") } catch { Write-Host "foto non riuscita: $_" } finally { $g.Dispose(); $i.Dispose() }
}
$vecchio = "$Installer/RadioRegia-Setup-0.1.1.exe"
$nuovo = "$Installer/RadioRegia-Setup-0.1.2.exe"

Write-Host '--- prima installazione: fa le sue domande'
$p = Start-Process $vecchio -PassThru
$pagina = ''
foreach ($i in 1..60) { Start-Sleep -Milliseconds 500; $pagina = ([Finestre]::Elenco() -join "`n"); if ($pagina) { break } }
Write-Host $pagina; Foto 'prima-installazione'
Stop-Process -Id $p.Id -Force
if ($pagina -notmatch '#32770' -or $pagina -match 'Aggiornamento di') { throw 'la prima installazione non mostra la sua pagina' }

Write-Host '--- installo la 0.1.1 e la apro'
Start-Process $vecchio '/S' -Wait
$exe = Get-ChildItem "$env:LOCALAPPDATA\Programs", $env:ProgramFiles -Recurse -Depth 2 -Filter 'Radio Regia.exe' -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName
if (!$exe) { throw 'regia finta non installata' }
Write-Host "installata in $exe"
Start-Process $exe
Start-Sleep 5

Write-Host '--- aggiorno alla 0.1.2 come fa la regia (electron-updater)'
$inizio = Get-Date
$p = Start-Process $nuovo '--updated', '/S', '--force-run' -PassThru
$righe = @(); $n = 0
while (!$p.HasExited) {
  $s = ([int]((Get-Date) - $inizio).TotalSeconds)
  if ($s -gt 170) { Foto 'bloccato'; Stop-Process -Id $p.Id -Force; throw "l'installer non ha finito: $($righe[-1])" }
  $r = [Finestre]::Elenco() -join ' || '
  if ($r -ne ($righe | Select-Object -Last 1)) { $righe += $r; Write-Host "${s}s $r"; Foto ('aggiornamento-{0:d3}' -f $n++) }
  Start-Sleep -Milliseconds 400
}
Write-Host "finito in $([int]((Get-Date) - $inizio).TotalSeconds) s, codice $($p.ExitCode)"
Start-Sleep 2
Foto 'dopo'
$dopo = [Finestre]::Elenco() -join ' || '
Write-Host "dopo: $dopo"
if (!($righe -match 'Aggiornamento di Radio Regia.*barra=')) { throw 'la finestra con la barra non si è vista' }
if ($dopo -notmatch 'Chrome_WidgetWin_1\] Radio Regia' -or $dopo -match '#32770') { throw 'la regia non si è riaperta (o è rimasta la finestra dell''installer)' }
$v = (Get-Item $exe).VersionInfo.ProductVersion
if ($v -notmatch '^0\.1\.2') { throw "versione installata: $v" }
Write-Host "OK: barra vista, regia riaperta con la versione $v"
