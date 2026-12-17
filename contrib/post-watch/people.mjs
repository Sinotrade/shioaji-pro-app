// contrib/post-watch/people.mjs — 名人發文偵測：可以勾選追蹤的名單
//
// 一個人一筆：
//   id       代號（英數，存設定、看過的貼文都用它；上線後不要改）
//   name     畫面上的名字
//   group    畫面上的分組（台灣財經、國際）；照這裡第一次出現的順序排
//   intro    一句介紹（可以空白）：只寫身分與事實，不寫投資評價
//   sources  各平台的帳號：fb 填粉專或公開個人頁的網址；threads、ig、x 填帳號（@ 後面那段）；truth 只有川普讀得到（公開存檔）
// 加一個人＝在下面加一筆；平台的讀法在 contrib/post-watch/sites.mjs，不用動。
// 帳號改名或停用時改這裡；讀不到的平台畫面上會寫原因。
// 帳號都要是本人（或本人團隊）的官方帳號：臉書、IG 冒名的很多，要有官網、維基百科或新聞連過去才放。
// 預設一個都不勾；使用者勾了才讀，所以名單長不會多讀。

export const PEOPLE = [
    // ── 台灣財經 ──
    {
        id: 'banini',
        name: '巴ZZ',
        group: '台灣財經',
        intro: '財經網紅，粉專、Threads、IG 常同時發文',
        sources: [
            { platform: 'fb', url: 'https://www.facebook.com/DieWithoutBang/' },
            { platform: 'threads', account: 'banini31' },
            { platform: 'ig', account: 'banini31' },
        ],
    },
    {
        id: 'gooaye',
        name: '股癌',
        group: '台灣財經',
        intro: '財經 Podcast《股癌》主持人謝孟恭',
        sources: [
            { platform: 'fb', url: 'https://www.facebook.com/Gooaye' },
            { platform: 'ig', account: 'mengkung_h' },
        ],
    },
    {
        id: 'mofi',
        name: '老墨',
        group: '台灣財經',
        intro: '財經創作者，經營「老墨的市場觀測站」',
        sources: [{ platform: 'fb', url: 'https://www.facebook.com/mofi.investment' }],
    },
    {
        id: 'hsieh-chinho',
        name: '謝金河',
        group: '台灣財經',
        intro: '財信傳媒董事長，財經節目主持人',
        sources: [{ platform: 'fb', url: 'https://www.facebook.com/profile.php?id=100002304327218' }],
    },
    {
        id: 'agri',
        name: '阿格力',
        group: '台灣財經',
        intro: '財經 YouTuber，臺大生技博士',
        sources: [
            { platform: 'fb', url: 'https://www.facebook.com/lifeinvestment168' },
            { platform: 'threads', account: 'dr.agree88' },
        ],
    },
    {
        id: 'yutinghao',
        name: '游庭皓',
        group: '台灣財經',
        intro: '財經作家，「游庭皓的財經皓角」主持人',
        sources: [{ platform: 'fb', url: 'https://www.facebook.com/yutinghaosfinance' }],
    },
    {
        id: 'potawang',
        name: '王伯達',
        group: '台灣財經',
        intro: '財經作家，經營「王伯達觀點」',
        sources: [{ platform: 'fb', url: 'https://www.facebook.com/potawang' }],
    },
    {
        id: 'mrmarket',
        name: '市場先生',
        group: '台灣財經',
        intro: '理財部落客，經營「Mr.Market 市場先生」',
        sources: [{ platform: 'fb', url: 'https://www.facebook.com/Mr.Market.tw' }],
    },
    {
        id: 'chen-chungming',
        name: '陳重銘',
        group: '台灣財經',
        intro: '存股作家，前高職教師',
        sources: [{ platform: 'fb', url: 'https://www.facebook.com/bubuypope' }],
    },
    {
        id: 'redhouse',
        name: '雷浩斯',
        group: '台灣財經',
        intro: '價值投資作家',
        sources: [{ platform: 'threads', account: 'redhousevalue' }],
    },
    {
        id: 'emily',
        name: '艾蜜莉',
        group: '台灣財經',
        intro: '定存股作家、投資理財講師',
        sources: [{ platform: 'fb', url: 'https://www.facebook.com/emily0806' }],
    },
    {
        id: 'zrbros',
        name: '柴鼠兄弟',
        group: '台灣財經',
        intro: '雙人理財 YouTuber，用動畫講財經',
        sources: [
            { platform: 'fb', url: 'https://www.facebook.com/zrbros' },
            { platform: 'ig', account: 'zrbros' },
        ],
    },
    {
        id: 'greenhorn',
        name: '綠角',
        group: '台灣財經',
        intro: '指數化投資作家，經營「綠角財經筆記」',
        sources: [{ platform: 'fb', url: 'https://www.facebook.com/GreenHornFans' }],
    },
    {
        id: 'oldbull',
        name: '股海老牛',
        group: '台灣財經',
        intro: '存股作家',
        sources: [{ platform: 'fb', url: 'https://www.facebook.com/StockOldBull' }],
    },

    // ── 國際 ──
    {
        id: 'trump',
        name: '川普',
        group: '國際',
        intro: '美國總統；Truth Social 讀公開存檔，可能晚幾分鐘',
        sources: [
            { platform: 'truth', account: 'realDonaldTrump' },
            { platform: 'x', account: 'realDonaldTrump' },
            { platform: 'fb', url: 'https://www.facebook.com/DonaldTrump' },
            { platform: 'ig', account: 'realdonaldtrump' },
        ],
    },
    {
        id: 'musk',
        name: '馬斯克',
        group: '國際',
        intro: '特斯拉、SpaceX 執行長',
        sources: [{ platform: 'x', account: 'elonmusk' }],
    },
    {
        id: 'jensen',
        name: '黃仁勳',
        group: '國際',
        intro: '輝達（NVIDIA）創辦人，X 發文不多',
        sources: [{ platform: 'x', account: 'JensenHuang' }],
    },
    {
        id: 'bessent',
        name: '貝森特',
        group: '國際',
        intro: '美國財政部長（部長的職務帳號）',
        sources: [{ platform: 'x', account: 'SecScottBessent' }],
    },
    {
        id: 'cathie',
        name: '木頭姐',
        group: '國際',
        intro: 'ARK Invest 創辦人暨執行長 Cathie Wood',
        sources: [{ platform: 'x', account: 'CathieDWood' }],
    },
    {
        id: 'cramer',
        name: '克瑞莫',
        group: '國際',
        intro: 'CNBC《Mad Money》主持人 Jim Cramer',
        sources: [{ platform: 'x', account: 'jimcramer' }],
    },
    {
        id: 'ackman',
        name: '艾克曼',
        group: '國際',
        intro: '潘興廣場資本創辦人 Bill Ackman',
        sources: [{ platform: 'x', account: 'BillAckman' }],
    },
    {
        id: 'saylor',
        name: '塞勒',
        group: '國際',
        intro: 'Strategy（原微策略）執行董事長 Michael Saylor',
        sources: [{ platform: 'x', account: 'saylor' }],
    },
    {
        id: 'dalio',
        name: '達利歐',
        group: '國際',
        intro: '橋水基金創辦人 Ray Dalio',
        sources: [
            { platform: 'x', account: 'RayDalio' },
            { platform: 'fb', url: 'https://www.facebook.com/raydalio' },
            { platform: 'threads', account: 'raydalio' },
        ],
    },
    {
        id: 'altman',
        name: '奧特曼',
        group: '國際',
        intro: 'OpenAI 共同創辦人暨執行長 Sam Altman',
        sources: [{ platform: 'x', account: 'sama' }],
    },
];
