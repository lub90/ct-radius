<?php

declare(strict_types=1);

// Encrypts a plaintext with ct-pass-store's own RsaPasswordCipher and prints the base64 ciphertext.
// Usage: php typescript/scripts/make-encryption-sample.php <ct-pass-store dir> <public key PEM> <plaintext>
// Wired as backend/tests/Unit/Infrastructure/Crypto/RsaPasswordCipherTest.php does (fake ChurchTools, no cache).
// Reads ct-pass-store only; writes nothing.

use CtPassStore\Infrastructure\Crypto\RsaPasswordCipher;
use CtPassStore\Infrastructure\Kv\ExtensionData;
use CtPassStore\Infrastructure\Kv\KvSchema;
use CtPassStore\Infrastructure\Kv\KvSettingsRepository;
use CtPassStore\Tests\Support\FakeChurchToolsClient;

if ($argc !== 4) {
    fwrite(STDERR, "Usage: php make-encryption-sample.php <ct-pass-store dir> <public key PEM> <plaintext>\n");
    exit(2);
}
[, $dir, $publicKeyFile, $plaintext] = $argv;

require rtrim($dir, '/') . '/backend/vendor/autoload.php';

$pem = file_get_contents($publicKeyFile);
if ($pem === false) {
    fwrite(STDERR, "Cannot read $publicKeyFile\n");
    exit(1);
}

$fake = new FakeChurchToolsClient();
$ids = $fake->addModule(KvSchema::EXTENSION_KEY, [KvSchema::SETTINGS_CATEGORY, KvSchema::ENCRYPTION_CATEGORY, KvSchema::PASSWORD_CATEGORY]);
$fake->seedValue($ids[KvSchema::ENCRYPTION_CATEGORY], json_encode([KvSchema::PUBLIC_KEY => $pem], JSON_THROW_ON_ERROR));

$cipher = new RsaPasswordCipher(new KvSettingsRepository(new ExtensionData($fake), new \Psr\Log\NullLogger()));
echo $cipher->encrypt($plaintext), "\n";
