/* 商品資料。
 *
 * 2026-12-09：照 Kane 傳來的店裡價目表（茶單圖）填的，品名、價格、產地、重量、發酵、烘焙、風味都照抄。
 *   - 茶單上 A 和 G 都是「福壽梨山茶 750」，每一欄都一樣；V 也叫福壽梨山茶（800）。D、H 都叫大禹嶺（4兩 850／2兩 650）。
 *     照茶單全部列出來，用代號分辨，已經請 Kane 問家裡差在哪。問到之前不要自己合併或改名。
 *   - K 茶單寫「犁山」烏龍茶（不是梨山），照抄。代號沒有 U，茶單本來就沒有。
 *   - 加價購（禮盒）還沒放上來：要先問家裡怎麼搭配。
 *
 * 欄位說明：
 *   id       英文代號，不能重複；改了的話客人購物車裡的舊品項會被丟掉（app.js 會自動清）。
 *   code     茶單上的代號（A、B…），會顯示在名字前面，也會寫進訂單，店家才分得出同名的茶。沒有就不要寫。
 *   group    'bag' = 茶包，放在「茶包」那一區。茶葉不用寫。
 *   star     茶單上有 ★ 的寫 true。
 *   origin   產地。
 *   altitude 海拔（公尺），沒有就填 null。
 *   ferment  發酵程度（茶單「發酵」欄），直接顯示的文字。
 *   roast    烘焙（茶單「烘焙」欄），直接顯示的文字。
 *   liquor   茶湯顏色（#RRGGBB），畫在白瓷碗裡。每一區都依茶湯由淡到濃排，新增品項時照顏色插進去，
 *            同一個顏色裡照代號排。顏色照茶單「風味」欄寫的茶湯描述對應，同一種描述用同一個顏色：
 *              金黃透綠 #D9DB8C　金黃 #DDBF55　琥黃 #C9952F　琥珀 #A9651F　胭脂透亮 #A33A22
 *            茶包的茶單沒寫茶湯，是照名字推的（梨山 → 金黃、日月潭 → 胭脂、香片 → 金黃透綠）。
 *   desc     風味（茶單「風味」欄）。
 *   variants 規格與價格（新台幣），第一個是列表上顯示的價格。
 */
window.SAMPLE_DATA = false;

window.PRODUCTS = [
  // ---------- 茶葉：金黃透綠 ----------
  {
    id: 'c-shanlinxi-dongpian', code: 'C', name: '杉林溪冬片',
    origin: '南投杉林溪', altitude: null, ferment: '2分', roast: '生茶', liquor: '#D9DB8C',
    desc: '茶湯金黃透綠，喉韻清爽，淡淡奶香。',
    variants: [{ label: '4兩', price: 500 }],
  },
  {
    id: 'i-shanlinxi-jinxuan', code: 'I', name: '杉林溪金萱', star: true,
    origin: '南投杉林溪', altitude: null, ferment: '2分', roast: '生茶', liquor: '#D9DB8C',
    desc: '茶湯金黃透綠，喉韻清爽，淡淡奶香。',
    variants: [{ label: '4兩', price: 500 }],
  },
  // ---------- 茶葉：金黃 ----------
  {
    id: 'a-fushou-lishan', code: 'A', name: '福壽梨山茶',
    origin: '台中梨山', altitude: null, ferment: '2分', roast: '生茶', liquor: '#DDBF55',
    desc: '茶湯金黃，喉韻綿密，帶天然龍眼蜜香。',
    variants: [{ label: '4兩', price: 750 }],
  },
  {
    id: 'b-longfengxia', code: 'B', name: '龍鳳峽青茶',
    origin: '南投杉林溪', altitude: null, ferment: '3分', roast: '1分熟', liquor: '#DDBF55',
    desc: '茶湯金黃，喉韻厚實回甘。',
    variants: [{ label: '4兩', price: 400 }],
  },
  {
    id: 'd-dayuling', code: 'D', name: '大禹嶺', star: true,
    origin: '台中梨山', altitude: null, ferment: '2分', roast: '生茶', liquor: '#DDBF55',
    desc: '茶湯金黃，喉韻柔軟，山頭味十足耐泡。',
    variants: [{ label: '4兩', price: 850 }],
  },
  {
    id: 'e-wuling-lishan', code: 'E', name: '武陵梨山茶', star: true,
    origin: '台中梨山', altitude: null, ferment: '2分', roast: '生茶', liquor: '#DDBF55',
    desc: '茶湯金黃，喉韻輕柔，山頭味濃郁。',
    variants: [{ label: '4兩', price: 600 }],
  },
  {
    id: 'f-cuifeng-lishan', code: 'F', name: '翠峰梨山茶',
    origin: '南投翠峰', altitude: null, ferment: '2分', roast: '生茶', liquor: '#DDBF55',
    desc: '茶湯金黃，喉韻清甜，山頭味濃郁。',
    variants: [{ label: '4兩', price: 600 }],
  },
  {
    id: 'g-fushou-lishan', code: 'G', name: '福壽梨山茶',
    origin: '台中梨山', altitude: null, ferment: '2分', roast: '生茶', liquor: '#DDBF55',
    desc: '茶湯金黃，喉韻綿密，帶天然龍眼蜜香。',
    variants: [{ label: '4兩', price: 750 }],
  },
  {
    id: 'h-dayuling', code: 'H', name: '大禹嶺',
    origin: '台中梨山', altitude: null, ferment: '2分', roast: '生茶', liquor: '#DDBF55',
    desc: '茶湯金黃，喉韻回甘綿長，茶厚耐泡。',
    variants: [{ label: '2兩', price: 650 }],
  },
  {
    id: 'j-alishan-shoucai', code: 'J', name: '阿里山手採茶', star: true,
    origin: '嘉義阿里山', altitude: null, ferment: '2分', roast: '生茶', liquor: '#DDBF55',
    desc: '茶湯金黃，喉韻清甜，山頭味濃郁。',
    variants: [{ label: '4兩', price: 500 }],
  },
  {
    id: 'k-lishan-oolong', code: 'K', name: '犁山烏龍茶',
    origin: '台中梨山', altitude: null, ferment: '2分', roast: '生茶', liquor: '#DDBF55',
    desc: '茶湯金黃，喉韻輕柔香甜，山頭味濃。',
    variants: [{ label: '4兩', price: 600 }],
  },
  {
    id: 'l-huagang-lishan', code: 'L', name: '華岡梨山茶',
    origin: '台中梨山', altitude: null, ferment: '2分', roast: '生茶', liquor: '#DDBF55',
    desc: '茶湯金黃，喉韻輕柔，山頭味濃郁香氣十足。',
    variants: [{ label: '4兩', price: 800 }],
  },
  {
    id: 'm-shanlinxi-oolong', code: 'M', name: '杉林溪烏龍',
    origin: '南投杉林溪', altitude: null, ferment: '2分', roast: '生茶', liquor: '#DDBF55',
    desc: '茶湯金黃，自然回甘，清爽解膩。',
    variants: [{ label: '4兩', price: 400 }],
  },
  {
    id: 'v-fushou-lishan', code: 'V', name: '福壽梨山茶', star: true,
    origin: '台中梨山', altitude: null, ferment: '2分', roast: '生茶', liquor: '#DDBF55',
    desc: '茶湯金黃，喉韻綿長，山頭味濃郁耐泡。',
    variants: [{ label: '4兩', price: 800 }],
  },
  // ---------- 茶葉：琥黃 ----------
  {
    id: 'o-shanlinxi-qingshu', code: 'O', name: '杉林溪輕熟茶',
    origin: '南投杉林溪', altitude: null, ferment: '2分', roast: '2分熟', liquor: '#C9952F',
    desc: '茶湯琥黃，喉韻回甘濃郁，淡淡茶焙香氣。',
    variants: [{ label: '4兩', price: 500 }],
  },
  // ---------- 茶葉：琥珀 ----------
  {
    id: 'n-alishan-qingshu', code: 'N', name: '阿里山輕熟茶', star: true,
    origin: '嘉義阿里山', altitude: null, ferment: '3分', roast: '3分熟', liquor: '#A9651F',
    desc: '茶湯琥珀，喉韻濃郁，茶焙香氣十足。',
    variants: [{ label: '4兩', price: 300 }],
  },
  {
    id: 'p-alishan-bisai', code: 'P', name: '阿里山比賽級熟茶',
    origin: '嘉義阿里山', altitude: null, ferment: '3分', roast: '4分熟', liquor: '#A9651F',
    desc: '茶湯琥珀，喉韻強烈，茶葉深焙香氣十足。',
    variants: [{ label: '4兩', price: 500 }],
  },
  {
    id: 'q-hong-oolong', code: 'Q', name: '紅烏龍',
    origin: '南投杉林溪', altitude: null, ferment: '5分', roast: '2分熟', liquor: '#A9651F',
    desc: '茶湯琥珀，全發酵的烏龍茶，喉韻香氣十足耐泡。',
    variants: [{ label: '4兩', price: 600 }],
  },
  {
    id: 't-aged', code: 'T', name: '陳年老茶',
    origin: '南投杉林溪', altitude: null, ferment: '3分', roast: '5分熟', liquor: '#A9651F',
    desc: '茶湯琥珀，喉韻強烈，茶葉深焙香氣十足。',
    variants: [{ label: '2兩', price: 600 }],
  },
  // ---------- 茶葉：胭脂透亮 ----------
  {
    id: 'r-sunmoonlake-black', code: 'R', name: '日月潭紅茶',
    origin: '南投日月潭', altitude: null, ferment: '5分', roast: '1分熟', liquor: '#A33A22',
    desc: '茶湯胭脂透亮，全發酵紅茶，喉韻香氣十足耐泡。',
    variants: [{ label: '2兩', price: 350 }],
  },
  {
    id: 's-oriental-beauty', code: 'S', name: '東方美人茶',
    origin: '新竹峨眉', altitude: null, ferment: '5分', roast: '1分熟', liquor: '#A33A22',
    desc: '茶湯胭脂透亮，全發酵白毫烏龍，天然的淡龍眼蜜香，喉韻香氣十足耐泡。',
    variants: [{ label: '1兩', price: 500 }],
  },
  // ---------- 茶包（茶單「茶包系列」，沒有代號和產地） ----------
  {
    id: 'bag-jasmine', group: 'bag', name: '香片茶包', liquor: '#D9DB8C',
    variants: [{ label: '30包', price: 400 }],
  },
  {
    id: 'bag-lishan', group: 'bag', name: '梨山茶包', liquor: '#DDBF55',
    variants: [{ label: '30包', price: 400 }],
  },
  {
    id: 'bag-sunmoonlake', group: 'bag', name: '日月潭茶包', liquor: '#A33A22',
    variants: [{ label: '30包', price: 400 }],
  },
];
