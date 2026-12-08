"""升降單位（tick）、價格對齊、漲跌停計算。全部 Decimal。

來源（docs/research/R4、R7b，2026-10-02 查證）：
- 股票／TDR／封閉式基金：<10 0.01｜10–<50 0.05｜50–<100 0.1｜100–<500 0.5｜500–<1000 1｜≥1000 5
- ETF／ETN／受益證券：<50 0.01｜≥50 0.05
- 股票期貨（2026-07-06 起）：<10 0.01｜10–<50 0.05｜50–<100 0.1｜100–<500 0.5｜500–<2500 1｜≥2500 5
- ETF 期貨：<50 0.01｜≥50 0.05
- 指數期貨：TXF／MXF／TMF 1 點；電子期 EXF 0.05；金融期 FXF 0.2
- 漲停＝參考價×1.1 往下取到合法價；跌停＝參考價×0.9 往上取到合法價（用該價所在級距的 tick）。
  實際以 Shioaji 合約的 limit_up／limit_down 為準，這裡只做備援與交叉檢查。
"""
from __future__ import annotations

from dataclasses import dataclass
from decimal import ROUND_CEILING, ROUND_FLOOR, Decimal

from .models import KIND_FUTURE, ContractInfo

_D = Decimal

# (上界（不含）, tick)；最後一段上界為 None
STOCK_BANDS = ((_D("10"), _D("0.01")), (_D("50"), _D("0.05")), (_D("100"), _D("0.1")),
               (_D("500"), _D("0.5")), (_D("1000"), _D("1")), (None, _D("5")))
ETF_BANDS = ((_D("50"), _D("0.01")), (None, _D("0.05")))
STOCK_FUT_BANDS = ((_D("10"), _D("0.01")), (_D("50"), _D("0.05")), (_D("100"), _D("0.1")),
                   (_D("500"), _D("0.5")), (_D("2500"), _D("1")), (None, _D("5")))
INDEX_FUT_TICK = {"TXF": _D("1"), "MXF": _D("1"), "TMF": _D("1"), "EXF": _D("0.05"), "FXF": _D("0.2")}


class TickError(ValueError):
    pass


def _num(v) -> Decimal:
    """轉 Decimal。float（Shioaji 合約價是 float）先轉字串：10.05 不會變成 10.0500000000000007…。"""
    if isinstance(v, Decimal):
        return v
    if isinstance(v, float):
        return Decimal(repr(v))
    return Decimal(v)


@dataclass(frozen=True)
class TickRule:
    """一種升降單位規則：固定 tick（fixed）或級距表（bands）。"""
    bands: tuple = ()
    fixed: Decimal | None = None
    name: str = ""

    def tick_at(self, price: Decimal) -> Decimal:
        """price 所在級距的 tick（價格剛好在級距邊界時用上面那一級，例：50 → 0.1）。"""
        if self.fixed is not None:
            return self.fixed
        p = _num(price)
        for upper, tick in self.bands:
            if upper is None or p < upper:
                return tick
        raise TickError(f"無法判斷 {price} 的升降單位")

    def is_valid(self, price: Decimal) -> bool:
        p = _num(price)
        if p <= 0:
            return False
        return (p % self.tick_at(p)) == 0

    def round_down(self, price: Decimal) -> Decimal:
        """≤ price 的最大合法價（比最小 tick 還低時回最小合法價，不回 0）。"""
        p = _num(price)
        t = self.tick_at(p)
        v = (p / t).to_integral_value(rounding=ROUND_FLOOR) * t
        # 往下取整一定還在同一級距（級距下界是上下兩種 tick 的公倍數）
        return v.quantize(t) if v > 0 else t

    def round_up(self, price: Decimal) -> Decimal:
        """≥ price 的最小合法價。"""
        p = _num(price)
        t = self.tick_at(p)
        v = (p / t).to_integral_value(rounding=ROUND_CEILING) * t
        # 往上取整可能剛好碰到上一級距的下界（如 99.95→100），級距下界是兩種 tick 的公倍數，仍合法
        return v.quantize(t)

    def round_nearest(self, price: Decimal) -> Decimal:
        """最近的合法價；平手取低。（注意：交易所的「開盤競價基準」平手是取高，不要拿這個重建。）"""
        p = _num(price)
        lo, hi = self.round_down(p), self.round_up(p)
        if lo == hi:
            return lo
        return lo if (p - lo) <= (hi - p) else hi

    def step(self, price: Decimal, n: int) -> Decimal:
        """從合法價往上（n>0）或往下（n<0）走 n 檔。走到 0 以下 → TickError。"""
        p = _num(price)
        if not self.is_valid(p):
            raise TickError(f"{p} 不是合法價")
        for _ in range(abs(n)):
            if n > 0:
                p = p + self.tick_at(p)
            else:
                # 往下一檔：用「比 p 小一點」那一級距的 tick
                p = p - self.tick_at(p - _D("0.0000001"))
                if p <= 0:
                    raise TickError(f"{price} 往下 {abs(n)} 檔會低於最低價")
        return p

    def limits(self, reference: Decimal, pct: Decimal = _D("0.10")) -> tuple[Decimal, Decimal]:
        """依參考價算 (跌停, 漲停)（備援／交叉檢查用）。

        reference 要傳交易所的「參考價」原值（除權息／減資日是未取整的除權息參考價，
        例：2380 參考價 23.86），不是取整後的開盤競價基準；漲停＝參考價×(1+pct) 往下取到合法價、
        跌停＝參考價×(1−pct) 往上取到合法價（用漲跌停本身所在級距的 tick）。
        證交所 2026-06～09 除權息 936 筆對過 911 筆一致；其餘 25 筆是含現金增資的除權，
        交易所用較寬的基準，這裡算出來的範圍一定在交易所範圍之內（偏保守）。
        實際下單一律以 Shioaji 合約的 limit_up／limit_down 為準。"""
        ref = _num(reference)
        pct = _num(pct)
        up = self.round_down(ref * (1 + pct))
        dn = self.round_up(ref * (1 - pct))
        return dn, up


STOCK_RULE = TickRule(bands=STOCK_BANDS, name="股票")
ETF_RULE = TickRule(bands=ETF_BANDS, name="ETF")
STOCK_FUT_RULE = TickRule(bands=STOCK_FUT_BANDS, name="股票期貨")
ETF_FUT_RULE = TickRule(bands=ETF_BANDS, name="ETF期貨")


def rule_for(info: ContractInfo) -> TickRule:
    """依合約挑升降單位規則。"""
    if info.kind == KIND_FUTURE:
        uk = (info.underlying_kind or "").upper()
        if uk == "S":
            return STOCK_FUT_RULE
        if uk == "E":
            return ETF_FUT_RULE
        root = (info.root or info.code[:3]).upper()
        if root in INDEX_FUT_TICK:
            return TickRule(fixed=INDEX_FUT_TICK[root], name=root)
        if info.tick:
            return TickRule(fixed=_num(info.tick), name=root or "期貨")
        raise TickError(f"不知道 {info.code} 的升降單位（請把當天的日誌交給提供這個程式的人）")
    return ETF_RULE if info.is_etf else STOCK_RULE


def is_etf_code(code: str) -> bool:
    """台股 ETF 代號慣例：00 開頭（0050、00878、00631L…）。Shioaji 沒有直接旗標時的備援判斷。"""
    return code.startswith("00")
