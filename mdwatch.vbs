' md-live-watch launcher (no console window)
' Usage: double-click / drag a .md file or folder onto it (or the desktop shortcut) / context menu
Option Explicit
Dim sh, fso, dir, nodeExe, args, i, f
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)

nodeExe = "node"
If fso.FileExists(dir & "\node.path") Then
  Set f = fso.OpenTextFile(dir & "\node.path", 1)
  If Not f.AtEndOfStream Then nodeExe = Trim(f.ReadLine())
  f.Close
End If

args = ""
For i = 0 To WScript.Arguments.Count - 1
  args = args & " """ & WScript.Arguments(i) & """"
Next

sh.Run """" & nodeExe & """ """ & dir & "\server.js""" & args, 0, False
