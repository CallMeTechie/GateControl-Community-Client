; GateControl Community - NSIS-Anpassungen (electron-builder "nsis.include")
; WireGuard-nt ist in der App eingebettet, keine externe Installation noetig.

; Edition dieses Installers. Muss zu gatecontrol-client-core
; src/services/editions.js passen (Kill-Switch-Regelpraefix, Name der
; RDP-Freigaberegel sowie GUID und productName der jeweils ANDEREN
; Edition); test/installer-nsh.test.js prueft das.
!define GC_KS_PREFIX "GateControl_Community_KS"
!define GC_OTHER_KS_PREFIX "GateControl_Pro_KS"
!define GC_RDP_RULE "GateControl_Community_RDP_Allow_In_3389"
!define GC_OTHER_EDITION_GUID "c2dd862a-ec97-546e-8067-c1923aed53b2"
!define GC_OTHER_EDITION_PRODUCT "GateControl Pro Client"
!define GC_OTHER_EXIT "GateControl Pro Notausgang\internet-freigeben.ps1"
; Eingehende Regel fuer GateDrop (Direktuebertragung im WLAN, TCP 47731,
; nur aus dem lokalen Subnetz) - pro Edition eigener Name.
!define GC_GATEDROP_RULE "GateControl Community GateDrop"
!define GC_GATEDROP_PORT "47731"

; ======================================================================
; Kill-Switch-Aufraeumen beim Deinstallieren
; (Dieser Block ist in Pro- und Community-Client identisch; die Edition
; steckt nur in den Defines GC_KS_PREFIX / GC_OTHER_EDITION_* oben.)
;
; Der Kill-Switch (gatecontrol-client-core, services/killswitch.js) legt
; Firewall-Regeln mit dem Praefix "${GC_KS_PREFIX}_" an (pro Edition
; eigenes Praefix, abgeleitet in core services/editions.js) und setzt die
; Outbound-Policy der Profile Domain/Private/Public auf "blockoutbound".
; Wird deinstalliert, waehrend er aktiv ist, bliebe der PC ohne Internet.
; Regeln der anderen Edition werden nie angefasst.
;
; Altregeln: Versionen vor der Trennung nutzten in BEIDEN Apps das
; Praefix "GateControl_KS_". Diese Regeln tragen kein program= und sind
; keiner App zuzuordnen. Sie werden nur mitgeloescht, wenn die andere
; Edition weder installiert ist (Registry Software\<GUID> in HKLM/HKCU,
; Exe im Programmverzeichnis) noch laeuft (tasklist, deckt die portable
; Version ab) - sonst koennten sie zum aktiven Kill-Switch einer alten
; Version der anderen App gehoeren. Dieselbe Regel gilt im Core.
;
; Ablauf (die App ist zu diesem Zeitpunkt bereits beendet: electron-builder
; ruft CHECK_APP_RUNNING in un.onInit bzw. am Anfang der Uninstall-Section
; auf, also vor customUnInstall):
;   0. Pruefen, ob die andere Edition vorhanden ist ($6).
;   1. Alle Regeln, deren Anzeigename mit "${GC_KS_PREFIX}_" (und ggf.
;      "GateControl_KS_") beginnt, per PowerShell suchen. netsh "name="
;      setzt den Anzeigenamen (DisplayName); der interne Name ist eine
;      GUID. Deshalb wird nach DisplayName gefiltert. Das erfasst auch
;      dynamische Namen wie <Praefix>_Allow_PhysNet_<Subnetz>. Bei -like
;      ist "_" kein Platzhalter; "GateControl_KS_*" passt daher nicht auf
;      "GateControl_Pro_KS_..." oder "GateControl_Community_KS_...".
;   2. Nur wenn solche Regeln existierten: fuer jedes Profil mit
;      Outbound "Block" die Outbound-Policy auf "Allow" (Windows-Standard)
;      zuruecksetzen. Der Inbound-Teil bleibt unveraendert. Sperrt auch
;      der Kill-Switch der anderen Edition (sie ist da, ihre Regeln auch),
;      bleibt die Policy: Sie gehoert dann auch ihr. Aber nur, wenn sie
;      einen eigenen Notausgang hat; sonst stuende jemand ohne Ausweg da.
;   3. Die Regeln loeschen.
;   4. Fallback, falls PowerShell/NetSecurity nicht nutzbar ist: bekannte
;      feste Regelnamen per netsh loeschen (netsh "name=" ist ein exakter
;      Vergleich, keine Wildcard) und die Policy per netsh (Inbound-Teil
;      erhalten) zuruecksetzen, falls dabei Regeln gefunden wurden.
;
; Sicherheitsentscheidung: Die gesicherte Original-Policy in
; %APPDATA%\...\killswitch-state.json wird bewusst NICHT gelesen. Die
; Datei ist vom Benutzer beschreibbar, der Deinstaller laeuft mit
; Administratorrechten; ihr Inhalt darf keine Firewall-Einstellungen
; steuern. Stattdessen gilt: Existieren noch Kill-Switch-Regeln dieser
; App, stammt ein "blockoutbound" praktisch sicher vom Kill-Switch
; (dieselbe Annahme wie _repairPolicyIfLeftover() im Core), also wird der
; Windows-Standard "allowoutbound" wiederhergestellt. Existieren keine,
; bleibt die Policy unangetastet - der Benutzer koennte "blockoutbound"
; absichtlich eingestellt haben.
;
; Die Zustandsdatei selbst wird nicht geloescht: Der Deinstaller behaelt
; die Benutzerdaten (deleteAppDataOnUninstall ist nicht gesetzt); nur mit
; --delete-app-data entfernt electron-builder %APPDATA%\<App> komplett
; und damit auch die Datei. Eine liegengebliebene Datei ist harmlos: Bei
; einer Neuinstallation raeumt recoverStaleState() im Core sie auf.
;
; Register: $0 = powershell.exe, $1 = netsh.exe, $2 = Regeln gefunden,
; $3 = Rueckgabewert, $4 = Ausgabe, $5 = Treffer, $6 = andere Edition
; vorhanden. Alle werden gesichert und wiederhergestellt.
; ======================================================================

; ${OUT} = 1, wenn ${HAYSTACK} ${NEEDLE} enthaelt (ohne Beachtung der
; Gross-/Kleinschreibung, da StrCmp/"==" in NSIS case-insensitive ist).
!macro GC_STR_CONTAINS OUT HAYSTACK NEEDLE
  Push $R7
  Push $R8
  Push $R9
  StrCpy ${OUT} 0
  StrLen $R8 "${NEEDLE}"
  StrCpy $R7 0
  ${Do}
    StrCpy $R9 "${HAYSTACK}" $R8 $R7
    ${If} $R9 == ""
      ${ExitDo}
    ${EndIf}
    ${If} $R9 == "${NEEDLE}"
      StrCpy ${OUT} 1
      ${ExitDo}
    ${EndIf}
    IntOp $R7 $R7 + 1
  ${Loop}
  Pop $R9
  Pop $R8
  Pop $R7
!macroend

; $6 = 1, wenn die andere Edition installiert ist oder laeuft; im Zweifel 1.
; Registry-Ansicht: electron-builder setzt in un.onInit bereits
; SetRegView 64 (x64), dieselbe Ansicht, in die auch die andere Edition
; ihren Schluessel Software\<GUID> schreibt.
!macro GC_DETECT_OTHER_EDITION
  StrCpy $6 0
  ReadRegStr $4 HKLM "Software\${GC_OTHER_EDITION_GUID}" InstallLocation
  ${If} $4 != ""
    StrCpy $6 1
  ${EndIf}
  ReadRegStr $4 HKCU "Software\${GC_OTHER_EDITION_GUID}" InstallLocation
  ${If} $4 != ""
    StrCpy $6 1
  ${EndIf}
  ${If} ${FileExists} "$PROGRAMFILES64\${GC_OTHER_EDITION_PRODUCT}\${GC_OTHER_EDITION_PRODUCT}.exe"
    StrCpy $6 1
  ${EndIf}
  ${If} ${FileExists} "$PROGRAMFILES32\${GC_OTHER_EDITION_PRODUCT}\${GC_OTHER_EDITION_PRODUCT}.exe"
    StrCpy $6 1
  ${EndIf}
  ${If} $6 == 0
    nsExec::ExecToStack `"$SYSDIR\tasklist.exe" /FI "IMAGENAME eq ${GC_OTHER_EDITION_PRODUCT}.exe" /FO CSV /NH`
    Pop $3
    Pop $4
    ${If} $3 != 0
      StrCpy $6 1
    ${Else}
      !insertmacro GC_STR_CONTAINS $5 $4 "${GC_OTHER_EDITION_PRODUCT}.exe"
      ${If} $5 == 1
        StrCpy $6 1
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

; Fallback: Regel per netsh loeschen; $2 = 1, wenn sie existierte.
!macro GC_NETSH_DELETE_KS_RULE NAME
  nsExec::ExecToLog `"$1" advfirewall firewall delete rule name=${NAME}`
  Pop $3
  ${If} $3 == 0
    StrCpy $2 1
  ${EndIf}
!macroend

; Fallback: alle festen Regelnamen aus killswitch.js (Core) plus aeltere
; Versionen mit dem Praefix ${PREFIX} loeschen. Dynamische Namen
; (Allow_PhysNet_<Subnetz>) erfasst nur PowerShell.
!macro GC_NETSH_DELETE_KS_RULES PREFIX
  !insertmacro GC_NETSH_DELETE_KS_RULE ${PREFIX}_Allow_WG_Endpoint
  !insertmacro GC_NETSH_DELETE_KS_RULE ${PREFIX}_Allow_WG_Endpoint_In
  !insertmacro GC_NETSH_DELETE_KS_RULE ${PREFIX}_Allow_API
  !insertmacro GC_NETSH_DELETE_KS_RULE ${PREFIX}_Allow_API_Server
  !insertmacro GC_NETSH_DELETE_KS_RULE ${PREFIX}_Allow_API_Try
  !insertmacro GC_NETSH_DELETE_KS_RULE ${PREFIX}_Allow_VPN_Out
  !insertmacro GC_NETSH_DELETE_KS_RULE ${PREFIX}_Allow_VPN_Subnet
  !insertmacro GC_NETSH_DELETE_KS_RULE ${PREFIX}_Allow_VPN_DNS
  !insertmacro GC_NETSH_DELETE_KS_RULE ${PREFIX}_Allow_VPN_DNS_TCP
  !insertmacro GC_NETSH_DELETE_KS_RULE ${PREFIX}_Allow_VPN_In
  !insertmacro GC_NETSH_DELETE_KS_RULE ${PREFIX}_Allow_Loopback
  !insertmacro GC_NETSH_DELETE_KS_RULE ${PREFIX}_Allow_Loopback_In
  !insertmacro GC_NETSH_DELETE_KS_RULE ${PREFIX}_Allow_LAN_10_0_0_0_8
  !insertmacro GC_NETSH_DELETE_KS_RULE ${PREFIX}_Allow_LAN_172_16_0_0_12
  !insertmacro GC_NETSH_DELETE_KS_RULE ${PREFIX}_Allow_LAN_192_168_0_0_16
  !insertmacro GC_NETSH_DELETE_KS_RULE ${PREFIX}_Allow_LAN_In_10_0_0_0_8
  !insertmacro GC_NETSH_DELETE_KS_RULE ${PREFIX}_Allow_LAN_In_172_16_0_0_12
  !insertmacro GC_NETSH_DELETE_KS_RULE ${PREFIX}_Allow_LAN_In_192_168_0_0_16
  !insertmacro GC_NETSH_DELETE_KS_RULE ${PREFIX}_Allow_DHCP
  !insertmacro GC_NETSH_DELETE_KS_RULE ${PREFIX}_Allow_DHCP_In
  !insertmacro GC_NETSH_DELETE_KS_RULE ${PREFIX}_Block_All_Out
  !insertmacro GC_NETSH_DELETE_KS_RULE ${PREFIX}_Block_All_In
!macroend

; Fallback: steht die Policy von ${PROFILE} auf "${INBOUND},BlockOutbound",
; auf "${INBOUND},allowoutbound" setzen (Inbound-Teil bleibt erhalten).
; Erwartet die Ausgabe von "netsh advfirewall show <profil> firewallpolicy"
; in $4. Die Werte sind in netsh nicht lokalisiert, nur die Beschriftungen.
!macro GC_NETSH_RESTORE_OUTBOUND_IF PROFILE INBOUND
  !insertmacro GC_STR_CONTAINS $5 $4 "${INBOUND},BlockOutbound"
  ${If} $5 == 1
    DetailPrint "GateControl: ${PROFILE}profile ${INBOUND},BlockOutbound -> ${INBOUND},AllowOutbound"
    nsExec::ExecToLog `"$1" advfirewall set ${PROFILE}profile firewallpolicy ${INBOUND},allowoutbound`
    Pop $3
  ${EndIf}
!macroend

!macro GC_NETSH_RESTORE_OUTBOUND PROFILE
  nsExec::ExecToStack `"$1" advfirewall show ${PROFILE}profile firewallpolicy`
  Pop $3
  Pop $4
  ${If} $3 == 0
    ; "BlockInbound,BlockOutbound" ist kein Teilstring von
    ; "BlockInboundAlways,BlockOutbound" - die Muster schliessen sich aus.
    !insertmacro GC_NETSH_RESTORE_OUTBOUND_IF ${PROFILE} BlockInboundAlways
    !insertmacro GC_NETSH_RESTORE_OUTBOUND_IF ${PROFILE} BlockInbound
    !insertmacro GC_NETSH_RESTORE_OUTBOUND_IF ${PROFILE} AllowInbound
    !insertmacro GC_NETSH_RESTORE_OUTBOUND_IF ${PROFILE} NotConfigured
  ${EndIf}
!macroend

!macro GC_CLEANUP_KILLSWITCH_FIREWALL
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6

  ; Der Deinstaller ist ein 32-Bit-Prozess. Ueber Sysnative werden auf
  ; 64-Bit-Windows die nativen 64-Bit-Programme gestartet.
  ${If} ${FileExists} "$WINDIR\Sysnative\netsh.exe"
    StrCpy $0 "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
    StrCpy $1 "$WINDIR\Sysnative\netsh.exe"
  ${Else}
    StrCpy $0 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
    StrCpy $1 "$SYSDIR\netsh.exe"
  ${EndIf}

  !insertmacro GC_DETECT_OTHER_EDITION
  ${If} $6 == 1
    DetailPrint "GateControl: ${GC_OTHER_EDITION_PRODUCT} vorhanden - Altregeln GateControl_KS_* bleiben erhalten."
  ${EndIf}

  DetailPrint "GateControl: Kill-Switch-Firewallregeln (${GC_KS_PREFIX}_*) entfernen ..."
  StrCpy $2 0

  ; Exit-Codes: 10 = Regeln gefunden, Policy geprueft und Regeln geloescht;
  ; 0 = keine Kill-Switch-Regeln vorhanden (Policy bleibt unveraendert);
  ; alles andere (auch "error" von nsExec) = Fallback ueber netsh.
  ; Hinweis: "$$" ist in NSIS ein literales "$" fuer PowerShell.
  ${If} $6 == 1
    ; Nur eigene Regeln; die Policy bleibt, wenn die andere Edition sperrt und einen Notausgang hat
    nsExec::ExecToLog `"$0" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$env:PSModulePath=$$PSHOME+'\Modules'; $$ErrorActionPreference='Stop'; try { $$ks = @(Get-NetFirewallRule -PolicyStore PersistentStore | Where-Object { $$_.DisplayName -like '${GC_KS_PREFIX}_*' }); if ($$ks.Count -eq 0) { exit 0 }; $$other = { [IO.File]::Exists([Environment]::GetFolderPath('ProgramFiles')+'\${GC_OTHER_EXIT}') -and @(Get-NetFirewallRule -PolicyStore PersistentStore | Where-Object { $$_.DisplayName -like '${GC_OTHER_KS_PREFIX}_*' }).Count -gt 0 }; $$open = { foreach ($$p in 'Domain','Private','Public') { if ((Get-NetFirewallProfile -PolicyStore PersistentStore -Name $$p).DefaultOutboundAction -eq 'Block') { Set-NetFirewallProfile -PolicyStore PersistentStore -Name $$p -DefaultOutboundAction Allow } } }; if (-not (& $$other)) { & $$open }; $$ks | Remove-NetFirewallRule; if (-not (& $$other)) { & $$open }; exit 10 } catch { exit 2 }"`
  ${Else}
    ; Eigene Regeln plus Altregeln (andere Edition nicht vorhanden)
    nsExec::ExecToLog `"$0" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$env:PSModulePath=$$PSHOME+'\Modules'; $$ErrorActionPreference='Stop'; try { $$ks = @(Get-NetFirewallRule -PolicyStore PersistentStore | Where-Object { $$_.DisplayName -like '${GC_KS_PREFIX}_*' -or $$_.DisplayName -like 'GateControl_KS_*' }); if ($$ks.Count -eq 0) { exit 0 }; foreach ($$p in 'Domain','Private','Public') { if ((Get-NetFirewallProfile -PolicyStore PersistentStore -Name $$p).DefaultOutboundAction -eq 'Block') { Set-NetFirewallProfile -PolicyStore PersistentStore -Name $$p -DefaultOutboundAction Allow } }; $$ks | Remove-NetFirewallRule; exit 10 } catch { exit 2 }"`
  ${EndIf}
  Pop $3

  ${If} $3 == 10
    DetailPrint "GateControl: Kill-Switch-Regeln entfernt, Outbound-Policy wiederhergestellt."
  ${ElseIf} $3 == 0
    DetailPrint "GateControl: Keine Kill-Switch-Regeln vorhanden."
  ${Else}
    DetailPrint "GateControl: PowerShell nicht nutzbar ($3), Fallback ueber netsh."
    !insertmacro GC_NETSH_DELETE_KS_RULES ${GC_KS_PREFIX}
    ${If} $6 == 0
      !insertmacro GC_NETSH_DELETE_KS_RULES GateControl_KS
    ${EndIf}

    ; Sperrt die andere Edition, bleibt die Policy (feste Regel jedes Kill-Switch: Allow_Loopback)
    ${If} $6 == 1
    ${AndIf} ${FileExists} "$PROGRAMFILES64\${GC_OTHER_EXIT}"
      nsExec::ExecToLog `"$1" advfirewall firewall show rule name=${GC_OTHER_KS_PREFIX}_Allow_Loopback`
      Pop $3
      ${If} $3 == 0
        StrCpy $2 0
      ${EndIf}
    ${EndIf}

    ${If} $2 == 1
      !insertmacro GC_NETSH_RESTORE_OUTBOUND domain
      !insertmacro GC_NETSH_RESTORE_OUTBOUND private
      !insertmacro GC_NETSH_RESTORE_OUTBOUND public
    ${Else}
      DetailPrint "GateControl: Keine eigene Sperre allein, Policy bleibt unveraendert."
    ${EndIf}
  ${EndIf}

  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!macroend
; ====================== Ende Kill-Switch-Aufraeumen =====================

; ======================================================================
; RDP-Freigabe aufraeumen beim Deinstallieren
; (Dieser Block ist in Pro- und Community-Client identisch; die Edition
; steckt nur in den Defines GC_RDP_RULE / GC_OTHER_EDITION_* oben.)
;
; rdp-allow.js im Core legt die eingehende Regel "${GC_RDP_RULE}"
; (TCP 3389 aus dem VPN-Subnetz) an - pro Edition eigener Name, siehe
; core services/editions.js. Die Regel der anderen Edition wird nie
; angefasst.
;
; Altregel: Versionen vor der Trennung nutzten in BEIDEN Apps den Namen
; "GateControl_RDP_Allow_In_3389". Sie ist keiner App zuzuordnen und wird
; nur geloescht, wenn die andere Edition weder installiert ist noch
; laeuft (GC_DETECT_OTHER_EDITION, im Zweifel "vorhanden"). Dieselbe
; Regel gilt im Core (RdpAllow.removeLegacyRule()).
;
; netsh "name=" ist ein exakter Vergleich des Anzeigenamens, keine
; Wildcard. Register $1, $3-$6 werden gesichert und wiederhergestellt.
; ======================================================================
!define GC_LEGACY_RDP_RULE "GateControl_RDP_Allow_In_3389"

!macro GC_CLEANUP_RDP_FIREWALL
  Push $1
  Push $3
  Push $4
  Push $5
  Push $6

  ${If} ${FileExists} "$WINDIR\Sysnative\netsh.exe"
    StrCpy $1 "$WINDIR\Sysnative\netsh.exe"
  ${Else}
    StrCpy $1 "$SYSDIR\netsh.exe"
  ${EndIf}

  DetailPrint "GateControl: RDP-Freigabe (${GC_RDP_RULE}) entfernen ..."
  nsExec::ExecToLog `"$1" advfirewall firewall delete rule name=${GC_RDP_RULE}`
  Pop $3

  !insertmacro GC_DETECT_OTHER_EDITION
  ${If} $6 == 0
    nsExec::ExecToLog `"$1" advfirewall firewall delete rule name=${GC_LEGACY_RDP_RULE}`
    Pop $3
  ${Else}
    DetailPrint "GateControl: ${GC_OTHER_EDITION_PRODUCT} vorhanden - Altregel ${GC_LEGACY_RDP_RULE} bleibt erhalten."
  ${EndIf}

  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $1
!macroend
; ====================== Ende RDP-Freigabe-Aufraeumen ====================

; ======================================================================
; GateDrop (Plugin gatecontrol-gatedrop): Direktuebertragung im WLAN
; (Block in Pro- und Community-Client identisch; Name in GC_GATEDROP_RULE).
;
; Die App hoert auf TCP ${GC_GATEDROP_PORT}, gebunden nur an private
; LAN-Adressen (core services/gatedrop-listener.js). Die Freigabe gilt nur
; fuer die App-Exe und nur fuer Gegenstellen im lokalen Subnetz, in allen
; Firewall-Profilen: Windows stuft das Heim-WLAN oft als "Oeffentlich" ein,
; dann kam das Handy nicht an den PC (GateDrop fiel auf den Server zurueck).
; Von ausserhalb des Subnetzes bleibt der Port zu.
; ======================================================================
!macro GC_GATEDROP_FIREWALL_ADD
  nsExec::ExecToLog '"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="${GC_GATEDROP_RULE}"'
  nsExec::ExecToLog '"$SYSDIR\netsh.exe" advfirewall firewall add rule name="${GC_GATEDROP_RULE}" dir=in action=allow protocol=TCP localport=${GC_GATEDROP_PORT} remoteip=localsubnet profile=any program="$INSTDIR\${APP_EXECUTABLE_FILENAME}" enable=yes'
!macroend

!macro GC_GATEDROP_FIREWALL_REMOVE
  nsExec::ExecToLog '"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="${GC_GATEDROP_RULE}"'
!macroend

; "Senden an -> GateDrop": die App legt GateDrop.lnk im SendTo-Ordner des
; Benutzers an. Beim Deinstallieren entfernen, ausser die andere Edition ist
; noch vorhanden (sie teilt sich den Namen und legt ihn sonst beim naechsten
; Start ohnehin neu an). Register $3-$6 werden gesichert.
!macro GC_GATEDROP_SENDTO_REMOVE
  Push $3
  Push $4
  Push $5
  Push $6
  !insertmacro GC_DETECT_OTHER_EDITION
  ${If} $6 == 0
    SetShellVarContext current
    Delete "$APPDATA\Microsoft\Windows\SendTo\GateDrop.lnk"
    SetShellVarContext all
  ${EndIf}
  Pop $6
  Pop $5
  Pop $4
  Pop $3
!macroend
; ====================== Ende GateDrop ===================================

; ======================================================================
; Wer hier installiert oder deinstalliert: Die App wird dabei beendet. Was neben ihr laeuft, solange der Kill-Switch sperrt
; (resources/notausgang/internet-freigeben.ps1), startet sie dann nicht neu, sondern wartet, bis dieser Prozess zu Ende ist.
; Nummer und Startzeit, weil Windows die Nummer spaeter wieder vergibt. Am Ende der Installation geht der Wert weg.
; ======================================================================
!define GC_EXIT_KEY "Software\GateControl Community Notausgang"
!macro GC_NOTE_INSTALLER
  Push $0
  Push $1
  System::Call 'kernel32::GetCurrentProcessId() i.r0'
  System::Call 'kernel32::GetProcessTimes(p -1, *l .r1, *l, *l, *l)'
  WriteRegStr HKLM "${GC_EXIT_KEY}" "Installer" "$0 $1"
  Pop $1
  Pop $0
!macroend

!macro customHeader
  ; Ohne Fenster gibt es kein .onGUIEnd. Mit Fenster waere es hier zu frueh: Die letzte Seite steht noch.
  Function .onInstSuccess
    ${If} ${Silent}
      DeleteRegKey HKLM "${GC_EXIT_KEY}"
    ${EndIf}
  FunctionEnd
  Function .onGUIEnd
    DeleteRegKey HKLM "${GC_EXIT_KEY}"
  FunctionEnd
!macroend

!macro customInit
  !insertmacro GC_NOTE_INSTALLER
!macroend

!macro customUnInit
  ; Bei einem Update laeuft sie im Installer, und der steht dort schon
  ${IfNot} ${isUpdated}
    !insertmacro GC_NOTE_INSTALLER
  ${EndIf}
!macroend

; ======================================================================
; Ordner fuer heruntergeladene Updates (core utils/admin-dir.js)
; Gibt es "${GC_UPDATE_DIR}" schon mit anderen Rechten, nimmt die App
; "... 2" bis "... 5". Entfernt wird nur, was so aussieht, wie die App es
; anlegt: keine Verknuepfung, Besitzer Administratoren oder SYSTEM, Rechte
; nicht geerbt, alle anderen duerfen hoechstens lesen (0x1200a9). Darin nur
; Installer (.exe) und angefangene Downloads (.part), dann der leere Ordner.
; Ohne PowerShell-Cmdlets, damit kein Modul geladen wird. Gelingt etwas nicht,
; bleibt der Ordner stehen.
; ======================================================================
!define GC_UPDATE_DIR "GateControl Community Update"
; Geoeffnete Kopien, wenn die App unter einem anderen Windows-Konto lief, je
; Person ein Ordner "S-1-...". Ausser der App kann dort niemand etwas anlegen.
!define GC_OPENED_DIR "GateControl Community Dateien"
; Der Notausgang aus dem Kill-Switch (src/main/block-exit.js), dazu sein Eintrag im Startmenue
!define GC_EXIT_DIR "GateControl Community Notausgang"

!macro GC_REMOVE_OWN_FOLDERS NAME CONTENT
  Push $0
  ${If} ${FileExists} "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
    StrCpy $0 "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
  ${Else}
    StrCpy $0 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  ${EndIf}
  nsExec::ExecToLog `"$0" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$adm='S-1-5-32-544','S-1-5-18'; $$sid=[Security.Principal.SecurityIdentifier]; foreach ($$n in '',' 2',' 3',' 4',' 5') { try { $$d=[IO.DirectoryInfo]('$PROGRAMFILES64\${NAME}'+$$n); if (-not $$d.Exists -or ([int]$$d.Attributes -band 1024)) { continue }; $$a=$$d.GetAccessControl(); $$r=@($$a.GetAccessRules($$true,$$true,$$sid)); $$ok=$$a.AreAccessRulesProtected -and $$r.Count -gt 0 -and $$adm -contains $$a.GetOwner($$sid).Value; foreach ($$e in $$r) { if ([int]$$e.AccessControlType -or ($$adm -notcontains $$e.IdentityReference.Value -and [int]$$e.FileSystemRights -ne 1179817)) { $$ok=0 } }; if (-not $$ok) { continue }; ${CONTENT}; $$d.Delete() } catch { } }; exit 0"`
  Pop $0
  Pop $0
!macroend

!macro customInstall
  ; GateDrop: eingehend TCP 47731, nur aus dem lokalen Subnetz
  ; (Programmpfad ueber ${APP_EXECUTABLE_FILENAME}, den electron-builder aus
  ; productName ableitet: "GateControl Community Client.exe")
  !insertmacro GC_GATEDROP_FIREWALL_ADD
!macroend

; Die letzte Seite. Nach einem Update aus der App (--updated) entfaellt sie: Der
; Installer startet die App und beendet sich. Laesst sie sich nicht starten,
; und bei einer Installation von Hand, bleibt die Seite mit "Ausfuehren".
; StartApp wie in electron-builder (templates/nsis/assistedInstaller.nsh):
; mit den Rechten der angemeldeten Person, nicht mit denen des Installers.
!macro customFinishPage
  Function StartApp
    ${If} ${isUpdated}
      StrCpy $1 "--updated"
    ${Else}
      StrCpy $1 ""
    ${EndIf}
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
  FunctionEnd

  ; $0 = 1, sobald die App laeuft. Windows fragt vorher nach Administratorrechten
  ; (consent.exe); solange die Frage offen ist, wird gewartet. Ist sie weg und
  ; die App nach 15 Sekunden nicht da, hat jemand abgelehnt oder sie startet
  ; nicht: 0. Spaetestens nach 10 Minuten geht es weiter.
  Function GcAppRuns
    Push $1
    Push $2
    Push $3
    Push $4
    System::Call 'kernel32::GetTickCount() i .r3' ; Beginn
    StrCpy $2 $3 ; zuletzt war die Frage offen
    ${Do}
      Sleep 1000
      nsExec::Exec `"$SYSDIR\cmd.exe" /C $SYSDIR\tasklist.exe /FI "IMAGENAME eq ${APP_EXECUTABLE_FILENAME}" /FO CSV /NH | "$SYSDIR\findstr.exe" /B /I /C:"\"${APP_EXECUTABLE_FILENAME}\""`
      Pop $1
      ${If} $1 == 0
        StrCpy $0 1
        ${ExitDo}
      ${EndIf}
      StrCpy $0 0
      System::Call 'kernel32::GetTickCount() i .r4'
      IntOp $1 $4 - $3
      ${If} $1 >= 600000
        ${ExitDo}
      ${EndIf}
      nsExec::Exec `"$SYSDIR\cmd.exe" /C $SYSDIR\tasklist.exe /FI "IMAGENAME eq consent.exe" /FO CSV /NH | "$SYSDIR\findstr.exe" /B /I /C:"\"consent.exe\""`
      Pop $1
      ${If} $1 == 0
        StrCpy $2 $4
      ${EndIf}
      IntOp $1 $4 - $2
    ${LoopUntil} $1 >= 15000
    Pop $4
    Pop $3
    Pop $2
    Pop $1
  FunctionEnd

  Function GcFinishPre
    ${If} ${isUpdated}
      Call StartApp
      Call GcAppRuns
      ${If} $0 == 1
        Abort
      ${EndIf}
    ${EndIf}
  FunctionEnd

  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_FUNCTION "StartApp"
  !define MUI_PAGE_CUSTOMFUNCTION_PRE GcFinishPre
  !insertmacro MUI_PAGE_FINISH
!macroend

!macro customUnInstall
  ; Bei einem Update (--updated) laeuft der alte Deinstaller vor der neuen
  ; Installation. Die App hat den Kill-Switch vorher geloest (README,
  ; "Pflicht-Updates"); die neue Version schaltet ihn beim Verbinden wieder ein.
  ; Regeln, die trotzdem noch da sind, raeumt sie beim Start auf.
  ${IfNot} ${isUpdated}
    !insertmacro GC_CLEANUP_KILLSWITCH_FIREWALL

    ; RDP-Freigabe dieser Edition (Altregel nur ohne andere Edition)
    !insertmacro GC_CLEANUP_RDP_FIREWALL

    ; Autostart-Aufgabe, die die App beim Aktivieren von "Mit Windows
    ; starten" anlegt (schtasks, weil die App Adminrechte braucht). Bei einem
    ; Update bleibt sie erhalten: Der Pfad zur Exe aendert sich nicht.
    nsExec::ExecToLog '"$SYSDIR\schtasks.exe" /Delete /F /TN "GateControlCommunityAutostart"'

    ; Ordner fuer heruntergeladene Updates (core utils/admin-dir.js). Bei einem
    ; Update bleibt er: Der neue Installer laeuft gerade daraus.
    !insertmacro GC_REMOVE_OWN_FOLDERS "${GC_UPDATE_DIR}" "foreach ($$f in $$d.GetFiles()) { if ('.exe','.part' -contains $$f.Extension) { try { $$f.Delete() } catch { } } }"
    !insertmacro GC_REMOVE_OWN_FOLDERS "${GC_OPENED_DIR}" "foreach ($$f in $$d.GetDirectories('S-1-*')) { if (-not ([int]$$f.Attributes -band 1024)) { try { $$f.Delete($$true) } catch { } } }"

    ; Erst jetzt, die Sperre ist schon aufgehoben: der Notausgang und sein Eintrag im Startmenue
    !insertmacro GC_REMOVE_OWN_FOLDERS "${GC_EXIT_DIR}" "foreach ($$f in 'internet-freigeben.ps1','freigegeben.txt','fehler.txt') { [IO.File]::Delete($$d.FullName+'\'+$$f) }; foreach ($$f in $$d.GetFiles('an-*.txt')) { $$f.Delete() }"
    SetShellVarContext all
    Delete "$SMPROGRAMS\GateControl Community - Internet freigeben.lnk"
    Delete "$SMPROGRAMS\GateControl Community - Unblock internet.lnk"
    DeleteRegKey HKLM "${GC_EXIT_KEY}"

    ; URL-Protokoll der Knoepfe in Windows-Benachrichtigungen. Die App
    ; registriert es selbst (setAsDefaultProtocolClient, HKCU); bei einem
    ; Update bleibt es erhalten, der Pfad zur Exe aendert sich nicht.
    DeleteRegKey HKCU "Software\Classes\gatecontrol-community"

    ; "Senden an -> GateDrop" (Verknuepfung, die die App anlegt)
    !insertmacro GC_GATEDROP_SENDTO_REMOVE
  ${EndIf}

  ; GateDrop-Freigabe (customInstall legt sie bei einem Update neu an)
  !insertmacro GC_GATEDROP_FIREWALL_REMOVE
!macroend
