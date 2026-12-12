import { Address } from '@ton/core';
import { TSB } from '../tsb.config';
import { CollectionConfig, MintItem } from './NftCollection';

/** Collection config from tsb.config.ts. `owner` overrides the owner (and the royalty receiver if it follows the owner). */
export function tsbCollectionConfig(owner?: Address): CollectionConfig {
    const o = owner ?? Address.parse(TSB.owner);
    return {
        owner: o,
        collectionContent: TSB.collectionContent,
        commonContent: TSB.commonContent,
        royalty: {
            factor: TSB.royalty.factor,
            base: TSB.royalty.base,
            address: TSB.royalty.address ? Address.parse(TSB.royalty.address) : o,
        },
    };
}

export function tsbItem(index: bigint, owner: Address, amount?: bigint): MintItem {
    if (index < 0n || index > TSB.maxIndex) throw new Error(`NFT number must be 0..${TSB.maxIndex}`);
    return { index, owner, content: TSB.itemContent(index), amount };
}

/** Full metadata URL of NFT #index. */
export const tsbItemUrl = (index: bigint) => TSB.commonContent + TSB.itemContent(index);
