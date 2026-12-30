'use strict';
const code = 'G2~安总,混混,曾总,枭割,我松,宁总,广坤,二狗,闻蒂,雷子,菜逼~tqi4ry.B.3210.7645;tqi5n7.A.5106.7342;tqi6dy.A.5140.7632;tqi78n.A.0348.7612;tqjwxg.B.897.124;tqjyby.A.172.984;tqjz1z.B.819.274;tqk017.A.1780.4293;tqk0v8.B.8124.0973;tqk1u3.B.4378.0192;tqlsm9.A.210.896;tqlthr.A.168.092;tqlugz.B.921a.8067;tqlv66.A.76a9.8201;tqlw5c.A.2187.a096;tqlwyv.B.8a07.1629;tqlxxa.B.3098.671a;tqlyqc.B.7963.081a;tqlzj8.A.061a.8397;tqpgkx.A.651.387;tqphk3.B.658.317;tqpjla.B.653.718;tqrema.A.173.860;tqrfl0.B.683.710;tqrgba.A.380.671';
const parts = code.split('~');
const roster = parts[1].split(',');
const n = roster.length;
const CS = '0123456789abcdefghijklmnopqrstuvwxyz';
function decodeIndices(s) {
  // base-n decoding: each char is a digit in base n (<=36 single char; >36 fixed-width multi char)
  const out = [];
  if (n <= 36) {
    for (const ch of s) out.push(CS.indexOf(ch));
  }
  return out;
}
const matches = parts[2].split(';').map(m => {
  const [id, win, a, b] = m.split('.');
  const ts = parseInt(id, 36);
  return {
    id,
    win,
    a: decodeIndices(a).map(i => roster[i]),
    b: decodeIndices(b).map(i => roster[i]),
    ts,
    beijing: new Date((ts + 8 * 3600) * 1000).toISOString().replace('T', ' ').slice(0, 16),
    utc: new Date(ts * 1000).toISOString().replace('T', ' ').slice(0, 16),
  };
});
console.log(JSON.stringify({ roster, count: matches.length, matches }, null, 2));
