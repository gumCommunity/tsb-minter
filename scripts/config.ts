import { NetworkProvider } from '@ton/blueprint';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';

export type Net = 'testnet' | 'mainnet';
export type Deployment = { minter?: string; collection?: string; admin?: string; jettonWallet?: string };

const FILE = join(__dirname, '..', 'deployments.json');

export function netOf(provider: NetworkProvider): Net {
    const n = provider.network();
    if (n === 'testnet' || n === 'mainnet') return n;
    throw new Error(`Unsupported network "${n}": use --testnet or --mainnet (or --custom ... --custom-type <net>)`);
}

export function loadDeployments(): Partial<Record<Net, Deployment>> {
    return existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : {};
}

export function saveDeployment(net: Net, d: Deployment) {
    const all = loadDeployments();
    all[net] = { ...(all[net] ?? {}), ...d };
    writeFileSync(FILE, JSON.stringify(all, null, 4) + '\n');
}

export const explorer = (net: Net, addr: string) =>
    `https://${net === 'testnet' ? 'testnet.' : ''}tonviewer.com/${addr}`;
