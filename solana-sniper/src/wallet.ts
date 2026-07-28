import { Keypair, Connection, PublicKey } from '@solana/web3.js';
import bs58 from 'bs58';
import { LAMPORTS_PER_SOL } from './constants.js';

/**
 * Accepts either a base58 secret key (Phantom export) or a JSON byte array
 * (solana-keygen file contents), since both are what people have on hand.
 */
export function keypairFromSecret(secret: string): Keypair {
  const trimmed = secret.trim();
  if (trimmed.startsWith('[')) {
    const bytes = Uint8Array.from(JSON.parse(trimmed) as number[]);
    return Keypair.fromSecretKey(bytes);
  }
  return Keypair.fromSecretKey(bs58.decode(trimmed));
}

export async function getSolBalance(connection: Connection, owner: PublicKey): Promise<number> {
  const lamports = await connection.getBalance(owner, 'confirmed');
  return lamports / LAMPORTS_PER_SOL;
}
