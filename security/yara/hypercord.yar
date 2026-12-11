rule EICAR_Test_Signature
{
  meta:
    description = "EICAR anti-malware test string; used to verify the YARA pipeline"
    severity = "test"
    confidence = "high"
  strings:
    $eicar = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*"
  condition:
    $eicar
}

rule PHP_Generic_Webshell_Obfuscation
{
  meta:
    description = "High-confidence combination of PHP webshell execution and request-controlled payload decoding"
    severity = "high"
    confidence = "medium"
    reference = "https://attack.mitre.org/techniques/T1505/003/"
  strings:
    $php = "<?php" ascii nocase
    $eval = "eval(" ascii nocase
    $decode = "base64_decode(" ascii nocase
    $request_post = "$_POST" ascii nocase
    $request_get = "$_GET" ascii nocase
  condition:
    $php and $eval and $decode and (1 of ($request_*))
}

rule Shell_Reverse_Shell_Command_Combination
{
  meta:
    description = "Shell script containing common reverse-shell primitives together"
    severity = "high"
    confidence = "medium"
    reference = "https://attack.mitre.org/techniques/T1059/004/"
  strings:
    $bash = "#!/bin/bash" ascii
    $devtcp = "/dev/tcp/" ascii
    $fd = "bash -i" ascii
    $exec = "0>&1" ascii
  condition:
    $bash and $devtcp and $fd and $exec
}
