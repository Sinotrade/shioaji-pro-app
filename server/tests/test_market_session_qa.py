"""Independent session QA: dated market fixtures, no SDK login or broker writes."""
from copy import deepcopy
from datetime import datetime, timedelta
from types import SimpleNamespace as NS
from unittest.mock import Mock

import pytest

from fubon_bridge.broker import Broker
from fubon_bridge.config import Config
from fubon_bridge.mapping import TAIPEI, contract_from_ticker
from fubon_bridge.market_session import MarketSessions


def instant(value):
    return datetime.fromisoformat(value).replace(tzinfo=TAIPEI)


def ticker_row(code, opening, closing):
    return dict(symbol=code, name=code, referencePrice=25000,
                settlementDate='2026-12-16', openDatetime=opening + '+08:00',
                closeDatetime=closing + '+08:00')


INDEX = {
    'regular': ticker_row('TMFL6', '2026-11-17T08:45:00', '2026-11-17T13:45:00'),
    'afterhours': ticker_row('TMFL6', '2026-11-17T15:00:00', '2026-11-18T05:00:00'),
}
FX = {
    'regular': ticker_row('RHFL6', '2026-11-17T08:45:00', '2026-11-17T16:15:00'),
    'afterhours': ticker_row('RHFL6', '2026-11-17T17:25:00', '2026-11-18T05:00:00'),
}


class NotFound(Exception):
    status_code = 404


@pytest.fixture
def market(monkeypatch):
    clock = [instant('2026-11-17T13:00:00')]
    monkeypatch.setattr('fubon_bridge.broker.now', lambda: clock[0])
    rows = deepcopy({'TMFL6': INDEX, 'RHFL6': FX})
    def ticker(symbol, session='regular'):
        row = rows[symbol].get(session)
        if row is None:
            raise NotFound()
        return deepcopy(row)
    events = []
    socket = NS(connect=Mock(), disconnect=Mock(), subscribe=Mock(), on=Mock())
    source = Mock(side_effect=ticker)
    broker = Broker(Config(mode='paper', session='auto'), lambda *args: events.append(args))
    broker.sdk = NS(marketdata=NS(rest_client=NS(futopt=NS(intraday=NS(ticker=source))),
                                 websocket_client=NS(futopt=socket)))
    for code, sessions in rows.items():
        broker.catalog[code] = contract_from_ticker(sessions['regular'], 'FUT')
        broker.catalog_full.add(code)
    return NS(broker=broker, socket=socket, rows=rows, clock=clock, events=events, source=source)


def test_each_instrument_uses_its_own_opening_instead_of_a_global_clock(market):
    market.clock[0] = instant('2026-11-17T15:01:00')
    index = market.broker.market_contract(dict(code='TMFL6', security_type='FUT'))
    fx = market.broker.market_contract(dict(code='RHFL6', security_type='FUT'))
    assert market.broker.session_for(index) == 'afterhours'
    assert market.broker.session_for(fx) == 'regular'
    market.clock[0] = instant('2026-11-17T17:25:00')
    assert market.broker.session_for(market.broker.market_contract(fx)) == 'afterhours'


def test_known_opening_switches_even_before_thirty_second_cache_expires(market):
    market.clock[0] = instant('2026-11-17T14:59:59')
    key = dict(code='TMFL6', security_type='FUT')
    assert market.broker.market_contract(key)['market_session'] == 'regular'
    market.clock[0] = instant('2026-11-17T15:00:00')
    assert market.broker.market_contract(key)['market_session'] == 'afterhours'


def test_404_no_night_stays_regular_while_transport_failure_is_not_no_night(market):
    market.rows['RHFL6'] = {'regular': FX['regular']}
    market.clock[0] = instant('2026-11-17T21:00:00')
    assert market.broker.market_contract(dict(code='RHFL6', security_type='FUT'))['market_session'] == 'regular'
    ticker = Mock(side_effect=[deepcopy(INDEX['regular']), RuntimeError('offline')])
    resolver = MarketSessions(ticker, clock=lambda: market.clock[0])
    with pytest.raises(RuntimeError, match='offline'):
        resolver.resolve('TMFL6')


def test_holiday_retains_latest_dated_session_without_inventing_weekday_hours():
    rows = {
        'regular': ticker_row('TMFL6', '2026-11-13T08:45:00', '2026-11-13T13:45:00'),
        'afterhours': ticker_row('TMFL6', '2026-11-13T15:00:00', '2026-11-14T05:00:00'),
    }
    resolver = MarketSessions(lambda symbol, session='regular': deepcopy(rows[session]),
                              clock=lambda: instant('2026-11-16T10:00:00'))
    assert resolver.resolve('TMFL6')['market_session'] == 'afterhours'


def test_cross_session_replays_books_and_trades_and_rejects_old_market_frames(market):
    broker = market.broker
    key = dict(code='TMFL6', security_type='FUT')
    broker.subscribe(key, 'Tick')
    broker.subscribe(key, 'BidAsk')
    broker.paper.tick = Mock()
    market.socket.subscribe.reset_mock()
    market.clock[0] = instant('2026-11-17T15:00:00')
    broker.refresh_market_sessions()
    assert broker.session_error is None
    assert len(market.socket.subscribe.call_args_list) == 2
    assert all(c.args[0]['afterHours'] is True for c in market.socket.subscribe.call_args_list)
    broker._on_market('futopt', dict(event='data', channel='trades', data=dict(
        symbol='TMFL6', time=int(instant('2026-11-17T13:40:00').timestamp() * 1e6),
        trades=[dict(price=26000, size=1)])))
    broker.paper.tick.assert_not_called()
    assert 'TMFL6' not in broker.quotes
    broker._on_market('futopt', dict(event='data', channel='trades', data=dict(
        symbol='TMFL6', time=int(instant('2026-11-17T15:00:00').timestamp() * 1e6),
        trades=[dict(price=26001, size=1)])))
    assert broker.quotes['TMFL6']['close'] == 26001
    broker.paper.tick.assert_called_once()


def test_reconnect_failure_recovery_still_notifies_browser_of_changed_session(market):
    broker = market.broker
    broker.subscribe(dict(code='TMFL6', security_type='FUT'), 'Tick')
    market.socket.connect.side_effect = [RuntimeError('socket down'), None]
    market.clock[0] = instant('2026-11-17T15:00:00')
    broker.refresh_market_sessions()
    assert broker.session_error
    broker.refresh_market_sessions()
    assert broker.session_error is None
    changes = [data for event, data in market.events if event == 'fubon_session_changed']
    assert changes == [dict(codes=['TMFL6'])]


def test_manual_session_never_requires_auto_metadata(market):
    from dataclasses import replace
    market.broker.config = replace(market.broker.config, session='afterhours')
    market.source.side_effect = AssertionError('manual mode must not query both sessions')
    contract = market.broker.market_contract(dict(code='TMFL6', security_type='FUT'))
    assert market.broker.session_for(contract) == 'afterhours'
    market.broker.refresh_market_sessions()
    market.source.assert_not_called()


def test_auto_retains_case_insensitive_trimmed_contract_resolution(market):
    contract = market.broker.market_contract(dict(code=' tmfl6 ', security_type='FUT'))
    assert contract['code'] == 'TMFL6'
    assert all(c.kwargs['symbol'] == 'TMFL6' for c in market.source.call_args_list)


def test_cold_night_only_contract_does_not_require_a_successful_day_ticker(market):
    market.clock[0] = instant('2026-11-17T21:00:00')
    del market.broker.catalog['TMFL6']
    market.broker.catalog_full.remove('TMFL6')
    del market.rows['TMFL6']['regular']
    contract = market.broker.market_contract(dict(code='TMFL6', security_type='FUT'))
    assert contract['market_session'] == 'afterhours'


def test_paper_quote_session_and_order_expiry_follow_the_same_resolved_window(market):
    broker = market.broker
    market.clock[0] = instant('2026-11-17T15:00:00')
    broker.paper.clock = lambda: market.clock[0]
    quote = Mock(return_value=dict(lastPrice=25001,
        lastTrade=dict(price=25001, bid=25000, ask=25002, time=int(market.clock[0].timestamp() * 1e6))))
    broker.sdk.marketdata.rest_client.futopt.intraday.quote = quote
    account = broker.account_rows()[0]
    trade = broker.place(dict(code='TMFL6', security_type='FUT'),
        dict(action='Buy', price=24000, quantity=1, price_type='LMT', order_type='ROD', octype='New'), account)
    assert trade['status']['status'] == 'Submitted'
    assert trade['contract']['market_session'] == 'afterhours'
    assert trade['paper']['expiresAt'] == instant('2026-11-18T05:00:00').timestamp()
    quote.assert_called_once_with(symbol='TMFL6', session='afterhours')


@pytest.mark.parametrize('time,expected', [('2026-11-17T13:00:00', 'Future'), ('2026-11-17T15:00:00', 'FutureNight')])
def test_native_order_constructor_gets_the_auto_resolved_market_without_login(market, time, expected):
    pytest.importorskip('fubon_neo')
    from dataclasses import replace
    market.clock[0] = instant(time)
    broker = market.broker
    broker.config = replace(broker.config, mode='live', live_enabled=True)
    broker.accounts_raw[('F', 'OFFLINE', 'ACCOUNT')] = NS(name='offline QA')
    captures = []
    raw = NS(lot=1, after_lot=1, filled_lot=0, status=10, seq_no='seq', order_no='N1',
             date='2026/11/17', symbol='FITX', expiry_date='202612', buy_sell='Buy', price=25000, order_type='New')
    broker.sdk.futopt = NS(place_order=lambda account, order: (captures.append(order) or NS(is_success=True, data=raw)))
    broker.connected_sockets.add('futopt')
    broker.place(dict(code='TMFL6', security_type='FUT'),
        dict(action='Buy', price=25000, quantity=1, price_type='LMT', order_type='IOC', octype='New'), broker.account_rows()[0])
    assert len(captures) == 1
    assert str(captures[0].market_type).endswith(expected)


def bar(time):
    return dict(date=f'2026-12-11T{time}:00+08:00', open=1, high=2, low=1, close=2, volume=1)


def test_weekend_chart_includes_friday_day_between_two_nights(market):
    market.clock[0] = instant('2026-12-13T19:00:00')
    market.rows['TMFL6'] = {
        'regular': ticker_row('TMFL6', '2026-12-11T08:45:00', '2026-12-11T13:45:00'),
        'afterhours': ticker_row('TMFL6', '2026-12-11T15:00:00', '2026-12-12T05:00:00'),
    }
    client = market.broker.sdk.marketdata.rest_client.futopt
    client.historical = NS(candles=lambda session='regular', **kw: {
        'data': [bar('04:59')] if session == 'afterhours' else [bar('08:45'), bar('13:44')]})
    client.intraday.candles = lambda session='regular', **kw: {
        'data': [bar('15:00')] if session == 'afterhours' else [bar('13:44')]}

    result = market.broker.kbars(dict(code='TMFL6', security_type='FUT'), '2026-12-10', '2026-12-13',
                                 all_sessions=True)
    assert [s[11:16] for s in result['datetime']] == ['05:00', '08:46', '13:45', '15:01']


def test_chart_includes_today_and_prefers_only_valid_intraday_updates(market):
    market.clock[0] = instant('2026-12-11T12:00:00')
    client = market.broker.sdk.marketdata.rest_client.futopt

    def history(session='regular', **params):
        assert params['from'] == params['to'] == '2026-12-11'
        if session == 'afterhours':
            return {'data': [bar('04:59')]}
        return {'data': [bar('08:45'), bar('08:46')]}

    def intraday(session='regular', **params):
        if session == 'afterhours':
            raise NotFound()
        return {'data': [dict(bar('08:45'), close=None), dict(bar('08:46'), close=1, volume=9)]}

    client.historical = NS(candles=history)
    client.intraday.candles = intraday
    key = dict(code='TMFL6', security_type='FUT')
    result = market.broker.kbars(key, '2026-12-11', '2026-12-11', all_sessions=True)
    assert [s[11:16] for s in result['datetime']] == ['05:00', '08:46', '08:47']
    assert result['Close'] == [2, 2, 1]
    assert result['Volume'] == [1, 1, 9]


def test_chart_missing_session_is_independent_but_other_errors_propagate(market):
    client = market.broker.sdk.marketdata.rest_client.futopt
    key = dict(code='TMFL6', security_type='FUT')
    market.clock[0] = instant('2026-12-13T12:00:00')
    fetch = Mock(side_effect=[NotFound(), {'data': [bar('04:59')]}, {'data': []}, TimeoutError()])
    client.historical = NS(candles=fetch)
    result = market.broker.kbars(key, '2026-12-11', '2026-12-11', all_sessions=True)
    assert result['datetime'] == ['2026-12-11T05:00:00+08:00']
    with pytest.raises(TimeoutError):
        market.broker.kbars(key, '2026-12-11', '2026-12-11', all_sessions=True)


def test_strategy_kbars_keep_only_resolved_session(market):
    market.clock[0] = instant('2026-11-17T16:00:00')
    client = market.broker.sdk.marketdata.rest_client.futopt
    client.intraday.candles = Mock(return_value={'data': []})
    market.broker.kbars(dict(code='TMFL6', security_type='FUT'), '2026-11-17', '2026-11-17')
    client.intraday.candles.assert_called_once_with(symbol='TMFL6', timeframe='1', sort='asc', session='afterhours')


def test_chart_hour_uses_aligned_day_bars_and_native_night(market):
    # Paper TMF 1!, 2026-12-10. Raw labels mark the start. Native day
    # hours start at 08:45, so use aligned quarters to preserve the 09:00 close.
    day = [
        {"date":"2026-12-10T08:45:00.000+08:00","contractMonth":"202612","open":39690,"high":39754,"low":39327,"close":39419,"volume":24076},
        {"date": "2026-12-10T09:00:00.000+08:00", "contractMonth": "202612", "open": 39414, "high": 39553, "low": 39259, "close": 39271, "volume": 27589},
        {"date": "2026-12-10T09:15:00.000+08:00", "contractMonth": "202612", "open": 39278, "high": 39430, "low": 39226, "close": 39298, "volume": 18647},
    ]
    night = [{"date":"2026-12-09T15:00:00.000+08:00","contractMonth":"202612","open":38619,"high":38741,"low":38599,"close":38682,"volume":13879}]
    market.clock[0] = instant('2026-12-14T10:00:00')
    client = market.broker.sdk.marketdata.rest_client.futopt
    def candles(timeframe, session='regular', **kwargs):
        assert timeframe == ('60' if session == 'afterhours' else '15')
        return dict(timeframe=timeframe, data=night if session == 'afterhours' else day)
    client.historical = NS(candles=candles)
    client.intraday.candles = candles
    result = market.broker.kbars(dict(code='TMFL6', security_type='FUT'), '2026-12-10', '2026-12-14',
                                 all_sessions=True, timeframe=60)
    assert result['timeframe'] == 60
    assert [s[11:16] for s in result['datetime']] == ['16:00', '09:00', '10:00']
    assert result['Open'] == [38619, 39690, day[1]['open']]
    assert result['Close'] == [38682, 39419, day[2]['close']]
    assert result['Volume'] == [13879, 24076, day[1]['volume'] + day[2]['volume']]


@pytest.mark.parametrize('minutes', [3, 5, 15, 60])
def test_stock_native_history_and_intraday(market, minutes):
    market.clock[0] = instant('2026-12-14T10:00:00')
    broker = market.broker
    broker.market_contract = lambda key: key
    client = NS(historical=NS(), intraday=NS())
    broker.sdk.marketdata.rest_client.stock = client
    def candles(**kwargs):
        assert kwargs['timeframe'] == str(minutes)
        return {'timeframe': str(minutes), 'data': [bar('09:00')]}
    client.historical.candles = client.intraday.candles = candles
    result = broker.kbars(dict(code='2330', security_type='STK'), '2026-12-10', '2026-12-14',
                          all_sessions=True, timeframe=minutes)
    assert result['timeframe'] == minutes
    assert result['datetime'] == [(instant('2026-12-11T09:00:00') + timedelta(minutes=minutes)).isoformat()]
    assert result['Volume'] == [1]


def test_future_three_minutes_and_unsupported_intervals(market):
    client = market.broker.sdk.marketdata.rest_client.futopt
    client.historical = NS(candles=Mock(return_value={'data': [bar('08:45')]}))
    key = dict(code='TMFL6', security_type='FUT')
    result = market.broker.kbars(key, '2026-11-12', '2026-11-12', all_sessions=True, timeframe=3)
    assert all(c.kwargs['timeframe'] == '1' for c in client.historical.candles.call_args_list)
    assert result.get('timeframe', 1) == 1
    for value in (0, -1, 7, True, '60', 60.0, None):
        with pytest.raises(ValueError):
            market.broker.kbars(key, '2026-11-12', '2026-11-12', all_sessions=True, timeframe=value)


@pytest.mark.parametrize('invalid', [dict(timeframe='5', data=[bar('08:46')]), dict(data=[bar('08:45')])])
def test_misaligned_native_data_retries_both_overlapping_sources(market, invalid):
    market.clock[0] = instant('2026-12-11T12:00:00')
    client = market.broker.sdk.marketdata.rest_client.futopt

    def history(timeframe, session='regular', **params):
        if session == 'afterhours':
            return {'data': []}
        if timeframe == '5':
            return dict(timeframe='5', data=[dict(bar('08:45'), volume=50)])
        return dict(data=[bar('08:45'), bar('08:46')])

    def intraday(timeframe, session='regular', **params):
        if session == 'afterhours':
            return {'data': []}
        if timeframe == '5':
            return invalid
        return dict(data=[dict(bar('08:46'), volume=7)])

    client.historical = NS(candles=history)
    client.intraday.candles = intraday
    key = dict(code='TMFL6', security_type='FUT')
    result = market.broker.kbars(key, '2026-12-11', '2026-12-11', all_sessions=True, timeframe=5)
    assert result['datetime'] == ['2026-12-11T08:50:00+08:00']
    assert result['Volume'] == [8]


@pytest.mark.parametrize('status', [401, 429])
def test_native_candles_propagate_permission_and_rate_errors(market, status):
    error = RuntimeError()
    error.status_code = status
    fetch = Mock(side_effect=error)
    market.broker.sdk.marketdata.rest_client.futopt.historical = NS(candles=fetch)
    with pytest.raises(RuntimeError):
        market.broker.kbars(dict(code='TMFL6', security_type='FUT'), '2026-11-12', '2026-11-12',
                            all_sessions=True, timeframe=5)
    fetch.assert_called_once()
