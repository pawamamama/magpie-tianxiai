# 原生读取天禧客户端登录态：只读，不修改安装目录。
# 调用 WrapPlugin.dll 的 pcm_plugin_action：
#   NEWPLUGIN_WRAPPLUGIN_LIDINITLIZE  -> 初始化 Lenovo ID
#   NEWPLUGIN_WRAPPLUGIN_GETLOGININFO -> 登录状态 / loginid
#   NEWPLUGIN_WRAPPLUGIN_GETTOKENV4   -> 已登录账号的 v4 token
#   NEWPLUGIN_WRAPPLUGIN_APP_RSASIGN  -> 原生 RSA 签名
# 只打印状态、打码 loginid、token 长度与 claims，绝不打印 token 明文。

param(
  [switch]$EmitToken,
  [string]$Canonical = ''
)

$ErrorActionPreference = 'Stop'

$root = 'C:\Program Files\Lenovo\AIAgent'
$realm = 'tianxi.lenovo.ai'
$loginurl = 'https://passport.lenovo.com/cnwebauthnv3/gateway?lenovoid.action=uilogin&lenovoid.hideqrlogin=0&lenovoid.hidewechat=0&lenovoid.hideqq=0&lenovoid.hidesina=0&lenovoid.hidelanguage=0&lenovoid.hidemaillogin=0&lenovoid.hideregemail=0'

Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class TxNative {
  [UnmanagedFunctionPointer(CallingConvention.Cdecl)] public delegate int Callback(IntPtr category, IntPtr content, IntPtr response);
  [UnmanagedFunctionPointer(CallingConvention.Cdecl)] public delegate int Initialize(IntPtr input, Callback callback);
  [UnmanagedFunctionPointer(CallingConvention.Cdecl)] public delegate int Action(IntPtr category, IntPtr content, out IntPtr response);
  [UnmanagedFunctionPointer(CallingConvention.Cdecl)] public delegate void Free(IntPtr response);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool SetDllDirectory(string path);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr LoadLibraryEx(string path, IntPtr file, uint flags);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr AddDllDirectory(string path);
  [DllImport("kernel32.dll", CharSet = CharSet.Ansi)] static extern IntPtr GetProcAddress(IntPtr module, string name);
  static Action action; static Free free;
  static IntPtr Utf8(string text) {
    byte[] bytes = Encoding.UTF8.GetBytes(text + "\0");
    IntPtr p = Marshal.AllocHGlobal(bytes.Length);
    Marshal.Copy(bytes, 0, p, bytes.Length);
    return p;
  }
  static string Read(IntPtr p) {
    int n = 0;
    while (n < 65536 && Marshal.ReadByte(p, n) != 0) n++;
    if (n >= 65536) throw new Exception("oversized");
    byte[] b = new byte[n];
    Marshal.Copy(p, b, 0, n);
    return Encoding.UTF8.GetString(b);
  }
  static int Reject(IntPtr category, IntPtr content, IntPtr response) { return 1; }
  public static void Open(string root, string config) {
    if (!SetDllDirectory(root)) throw new Exception("setdll");
    if (AddDllDirectory(root) == IntPtr.Zero) throw new Exception("adddll");
    if (AddDllDirectory(root + "\\lsf") == IntPtr.Zero) throw new Exception("adddll-lsf");
    if (LoadLibraryEx(root + "\\lsf\\LsfSdk.dll", IntPtr.Zero, 0x1100) == IntPtr.Zero) throw new Exception("load-lsf");
    IntPtr module = LoadLibraryEx(root + "\\WrapPlugin.dll", IntPtr.Zero, 0x1100);
    if (module == IntPtr.Zero) throw new Exception("load-wrap");
    action = (Action)Marshal.GetDelegateForFunctionPointer(GetProcAddress(module, "pcm_plugin_action"), typeof(Action));
    free = (Free)Marshal.GetDelegateForFunctionPointer(GetProcAddress(module, "pcm_plugin_buffer_free"), typeof(Free));
    Initialize init = (Initialize)Marshal.GetDelegateForFunctionPointer(GetProcAddress(module, "pcm_plugin_ininitialize"), typeof(Initialize));
    IntPtr input = Utf8(config);
    try { if (init(input, Reject) != 0) throw new Exception("initialize"); }
    finally { Marshal.FreeHGlobal(input); }
  }
  public static string Invoke(string category, string content) {
    IntPtr c = Utf8(category), p = Utf8(content), response = IntPtr.Zero;
    try {
      if (action(c, p, out response) != 0) throw new Exception("action");
      return response == IntPtr.Zero ? "" : Read(response);
    } finally {
      if (response != IntPtr.Zero) free(response);
      Marshal.FreeHGlobal(c); Marshal.FreeHGlobal(p);
    }
  }
}
'@

$config = @{ RegistryPath = 'Software\Lenovo\AIAgent'; InstallPath = $root } | ConvertTo-Json -Compress
try {
  [TxNative]::Open($root, $config)
  Write-Output 'OPEN=ok'
} catch {
  Write-Output "OPEN=failed:$($_.Exception.Message)"
  exit 1
}

$init = @{ realm = $realm; loginurl = $loginurl } | ConvertTo-Json -Compress
try {
  [void][TxNative]::Invoke('NEWPLUGIN_WRAPPLUGIN_LIDINITLIZE', $init)
  Write-Output 'LIDINIT=ok'
} catch {
  Write-Output "LIDINIT=failed:$($_.Exception.Message)"
}

$loginRaw = ''
for ($i = 1; $i -le 10; $i++) {
  Start-Sleep -Milliseconds 1000
  try {
    $loginRaw = [TxNative]::Invoke('NEWPLUGIN_WRAPPLUGIN_GETLOGININFO', '{}')
    $j = $loginRaw | ConvertFrom-Json
    if ($j.data) { $j = $j.data }
    $status = [string]$j.loginstatus
    Write-Output "POLL_$i=$status"
    if ($status -eq '1') { break }
  } catch {
    Write-Output "POLL_$i=error"
  }
}

try {
  Write-Output "LOGIN_RAW_LEN=$($loginRaw.Length)"
  $j = $loginRaw | ConvertFrom-Json
  if ($j.data) { $j = $j.data }
  $id = [string]$j.loginid
  if ($id.Length -gt 5) { $id = $id.Substring(0, 3) + '***' + $id.Substring($id.Length - 2) }
  Write-Output "LOGIN_STATUS=$($j.loginstatus) LOGIN_ID=$id"
} catch {
  Write-Output 'LOGIN_PARSE_FAILED'
}

try {
  $tokenRaw = [TxNative]::Invoke('NEWPLUGIN_WRAPPLUGIN_GETTOKENV4', '{}')
  $token = $tokenRaw.Trim()
  if ($token.StartsWith('"')) { $token = $token | ConvertFrom-Json }
  Write-Output "TOKEN_LEN=$($token.Length)"
  if ($token -match '^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$') {
    $payload = $token.Split('.')[1].Replace('-', '+').Replace('_', '/')
    $payload = $payload.PadRight($payload.Length + ((4 - $payload.Length % 4) % 4), '=')
    $claims = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($payload)) | ConvertFrom-Json
    $lid = [string]$claims.lid
    if ($lid.Length -gt 12) { $lid = $lid.Substring(0, 8) + '***' }
    Write-Output "TOKEN_LID=$lid EXP=$($claims.exp)"
    $script:tokenValue = $token
  } else {
    Write-Output 'TOKEN_FORMAT_UNEXPECTED'
  }
} catch {
  Write-Output "TOKEN=failed:$($_.Exception.Message)"
}

try {
  $sig = [TxNative]::Invoke('NEWPLUGIN_WRAPPLUGIN_APP_RSASIGN', 'a=1&b=2')
  Write-Output "SIGN_LEN=$($sig.Length)"
} catch {
  Write-Output "SIGN=failed:$($_.Exception.Message)"
}

if ($EmitToken -and $script:tokenValue) {
  Write-Output ("TOKEN_EMIT=" + $script:tokenValue)
}
if ($Canonical) {
  try {
    $sig = [TxNative]::Invoke('NEWPLUGIN_WRAPPLUGIN_APP_RSASIGN', $Canonical)
    Write-Output ("SIGN_EMIT=" + $sig)
  } catch {
    Write-Output 'SIGN_EMIT_FAILED'
  }
}
