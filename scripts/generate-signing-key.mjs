// ID トークン署名用の RSA-2048 鍵ペアを生成し、秘密鍵の JWK を標準出力に書き出す。
// 出力は秘密情報なので、ファイルやログに残さず Worker の Secret に直接渡すこと。
const { privateKey } = await crypto.subtle.generateKey(
	{
		name: 'RSASSA-PKCS1-v1_5',
		modulusLength: 2048,
		publicExponent: new Uint8Array([0x01, 0x00, 0x01]),
		hash: { name: 'SHA-256' },
	},
	true,
	['sign', 'verify'],
)
process.stdout.write(JSON.stringify(await crypto.subtle.exportKey('jwk', privateKey)))
