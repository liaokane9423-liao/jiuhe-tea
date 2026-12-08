/* 商品資料。
 *
 * ⚠️ 2026-12-08：下面全部是「範例資料」。茶名參考 Google 評論常提到的金萱、阿里山烏龍，
 *    其他品項、價格、產地、海拔、描述都是先填的假資料，上線前一定要換成店裡真的在賣的。
 *    換完把 SAMPLE_DATA 改成 false，頁面上的「範例資料」提示就會消失。
 *
 * 欄位說明：
 *   id       英文代號，不能重複；改了的話客人購物車裡的舊品項會被丟掉（app.js 會自動清）。
 *   liquor   茶湯顏色（#RRGGBB），畫在白瓷碗裡。列表依茶湯由淡到濃排，新增品項時照顏色插進去。
 *   altitude 海拔（公尺），沒有就填 null。
 *   roast    焙火／類型，直接顯示的文字。
 *   variants 規格與價格（新台幣），第一個是列表上顯示的價格。
 */
window.SAMPLE_DATA = true;

window.PRODUCTS = [
  {
    id: 'lishan-oolong',
    name: '梨山烏龍',
    origin: '台中梨山',
    altitude: 2000,
    roast: '清香',
    liquor: '#E4DA8E',
    desc: '高山冷涼，茶湯清亮帶花香，回甘長。',
    variants: [
      { label: '四兩 150g', price: 1000 },
      { label: '半斤 300g', price: 1900 },
    ],
  },
  {
    id: 'four-seasons',
    name: '四季春',
    origin: '南投名間',
    altitude: 400,
    roast: '清香',
    liquor: '#DCD27A',
    desc: '香氣明亮，價格親切，適合每天喝。',
    variants: [
      { label: '四兩 150g', price: 250 },
      { label: '半斤 300g', price: 480 },
    ],
  },
  {
    id: 'alishan-oolong',
    name: '阿里山烏龍',
    origin: '嘉義阿里山',
    altitude: 1400,
    roast: '清香',
    liquor: '#D8C664',
    desc: '香氣清揚，入口滑順，熱泡冷泡都適合。',
    variants: [
      { label: '四兩 150g', price: 600 },
      { label: '半斤 300g', price: 1150 },
    ],
  },
  {
    id: 'jinxuan',
    name: '金萱',
    origin: '嘉義阿里山',
    altitude: 1000,
    roast: '清香',
    liquor: '#D9BC55',
    desc: '帶淡淡奶香，冷泡也好喝。',
    variants: [
      { label: '四兩 150g', price: 400 },
      { label: '半斤 300g', price: 780 },
    ],
  },
  {
    id: 'charcoal-oolong',
    name: '炭焙烏龍',
    origin: '南投鹿谷',
    altitude: 800,
    roast: '重焙',
    liquor: '#A9651F',
    desc: '傳統炭焙，焙火香沉穩，茶湯琥珀色。',
    variants: [
      { label: '四兩 150g', price: 500 },
      { label: '半斤 300g', price: 950 },
    ],
  },
  {
    id: 'honey-black',
    name: '蜜香紅茶',
    origin: '花蓮瑞穗',
    altitude: 300,
    roast: '紅茶',
    liquor: '#8F3217',
    desc: '小綠葉蟬叮咬過的茶菁，帶天然蜜香。',
    variants: [
      { label: '四兩 150g', price: 400 },
      { label: '半斤 300g', price: 780 },
    ],
  },
];
