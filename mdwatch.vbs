' md-live-watch launcher (no console window)
' Usage: double-click / drag a .md file or folder onto it (or the desktop shortcut) / context menu
Option Explicit
Dim sh, fso, dir, nodeExe, args, i, f
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)

nodeExe = ""
If fso.FileExists(dir & "\runtime\node.exe") Then
  nodeExe = dir & "\runtime\node.exe"
ElseIf fso.FileExists(dir & "\node.exe") Then
  nodeExe = dir & "\node.exe"
ElseIf fso.FileExists(dir & "\node.path") Then
  Set f = fso.OpenTextFile(dir & "\node.path", 1)
  If Not f.AtEndOfStream Then nodeExe = Trim(f.ReadLine())
  f.Close
End If
If nodeExe = "" Then nodeExe = "node"

args = ""
For i = 0 To WScript.Arguments.Count - 1
  args = args & " """ & WScript.Arguments(i) & """"
Next

sh.Run """" & nodeExe & """ """ & dir & "\server.js""" & args, 0, False
