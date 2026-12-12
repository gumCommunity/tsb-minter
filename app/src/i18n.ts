// All UI texts. Add a language: a new key with the same fields; `pickLang` chooses it by prefix.
const en = {
    title: 'Ton Street Boys',
    tagline: 'A closed street club on TON',
    openInTinbar: 'Open in tin.bar',
    onlyInTinbar: 'This app works inside tin.bar: your wallet and transfers go through it.',

    price: 'Price',
    balance: 'Your balance',
    fee: 'Network fee',
    feeValue: (ton: string) => `≈ ${ton} TON`,
    feeHint: (item: string, attach: string) => `${item} TON stays on the NFT itself. ${attach} TON is attached, the rest comes back.`,
    next: 'Next',
    mint: (price: string) => `Mint for ${price} GUM`,
    signIn: 'Sign in to mint',
    notEnough: (n: string) => `Not enough GUM: ${n} more needed`,
    noTon: (ton: string) => `You need ${ton} TON for the fee`,
    paused: 'Minting is paused',
    soon: 'Minting opens soon',
    loading: 'Loading…',
    confirm: 'Confirm in the window and in your wallet…',
    minting: 'Minting… usually 10–30 seconds',
    slow: 'No NFT yet. If the mint did not go through, the GUM comes back by itself.',
    rejected: 'Cancelled.',
    busy: 'Another transfer is waiting for confirmation.',
    mismatch: 'Another wallet is connected than the one you signed in with on tin.bar.',
    error: 'Error:',
    yours: (n: string) => `TSB #${n} is yours!`,
    open: 'Open',
    again: 'Mint one more',

    aboutTitle: 'About',
    about:
        'Ton Street Boys is a closed digital club on TON. Every NFT is a unique PFP and a key to the inner circle. Each mint gives you the next number of the collection — what you get is a surprise.',
    legendary: 'Legendary',
    common: 'Common',
    legendaryHint: 'Green NFTs are legendary',
    commonHint: 'All the others are common',
    buyFor: (price: string) => `One NFT costs ${price} GUM.`,

    historyTitle: 'Latest mints',
    historyEmpty: 'Nothing minted yet.',
    you: 'you',
    justMinted: 'just minted',
};
const ru: typeof en = {
    title: 'Ton Street Boys',
    tagline: 'Закрытый уличный клуб на TON',
    openInTinbar: 'Открыть в tin.bar',
    onlyInTinbar: 'Это приложение работает внутри tin.bar: кошелёк и переводы — через него.',

    price: 'Цена',
    balance: 'Ваш баланс',
    fee: 'Комиссия',
    feeValue: (ton: string) => `≈ ${ton} TON`,
    feeHint: (item: string, attach: string) => `${item} TON остаются на самой NFT. К переводу ${attach} TON, излишек вернётся.`,
    next: 'Номер',
    mint: (price: string) => `Минт за ${price} GUM`,
    signIn: 'Войти, чтобы минтить',
    notEnough: (n: string) => `Не хватает ${n} GUM`,
    noTon: (ton: string) => `Нужно ${ton} TON на комиссию`,
    paused: 'Минт на паузе',
    soon: 'Минт скоро откроется',
    loading: 'Загрузка…',
    confirm: 'Подтвердите в окне и в кошельке…',
    minting: 'Минтим… обычно 10–30 секунд',
    slow: 'NFT пока не видно. Если минт не прошёл, GUM вернутся сами.',
    rejected: 'Отменено.',
    busy: 'Предыдущий перевод ещё ждёт подтверждения.',
    mismatch: 'Подключён другой кошелёк, не тот, которым вы вошли на tin.bar.',
    error: 'Ошибка:',
    yours: (n: string) => `TSB #${n} теперь ваш!`,
    open: 'Открыть',
    again: 'Минт ещё одной',

    aboutTitle: 'Описание',
    about:
        'Ton Street Boys — закрытый цифровой клуб на TON. Каждая NFT — уникальный PFP и ключ во внутренний круг. Минт выдаёт следующий номер коллекции — что выпадет, заранее не знает никто.',
    legendary: 'Легендарная',
    common: 'Обычная',
    legendaryHint: 'Зелёные NFT — легендарные',
    commonHint: 'Все остальные — обычные',
    buyFor: (price: string) => `Купить одну NFT можно за ${price} GUM.`,

    historyTitle: 'Последние минты',
    historyEmpty: 'Пока ничего не сминчено.',
    you: 'вы',
    justMinted: 'только что',
};

export type Texts = typeof en;
const LANGS: Record<string, Texts> = { en, ru };

export const pickLang = (lang: string): Texts => LANGS[lang.toLowerCase().slice(0, 2)] ?? en;
