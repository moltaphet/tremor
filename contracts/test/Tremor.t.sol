// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {QuakeProof, Attestation, AttNetworkRequest, AttNetworkResponseResolve, Attestor} from "../src/QuakeProof.sol";
import {Tremor, IERC20} from "../src/Tremor.sol";
import {DemoToken} from "../src/demo/DemoToken.sol";

contract Harness {
    function hash(Attestation calldata a) external pure returns (bytes32) {
        return QuakeProof.hash(a);
    }

    function date(uint32 d) external pure returns (string memory) {
        return QuakeProof.date(d);
    }

    function fixed2(int32 v) external pure returns (string memory) {
        return QuakeProof.fixed2(v);
    }

    function url(QuakeProof.Zone calldata z, uint32 a, uint32 b) external pure returns (string memory) {
        return QuakeProof.url(z, a, b);
    }
}

contract TremorTest is Test {
    Harness h = new Harness();
    DemoToken tok;
    Tremor t;
    uint256 constant KEY = 0xA11CE;
    address ana = makeAddr("ana"); // buyer
    address lp = makeAddr("lp");
    address lp2 = makeAddr("lp2");
    address bo = makeAddr("bo");
    uint32 constant D = 20810; // 2026-12-23
    QuakeProof.Zone tokyo = QuakeProof.Zone(3568, 13965, 300, 50);

    function setUp() public {
        tok = new DemoToken();
        t = new Tremor(IERC20(address(tok)), vm.addr(KEY));
        vm.warp(uint256(D) * 1 days + 10 hours);
        address[4] memory all = [ana, lp, lp2, bo];
        for (uint256 i; i < 4; ++i) {
            tok.mint(all[i], 100_000e18);
            vm.prank(all[i]);
            tok.approve(address(t), type(uint256).max);
        }
        vm.prank(lp);
        t.add(10_000e18);
    }

    function att(address to, QuakeProof.Zone memory z, uint32 from, uint32 end, uint256 n)
        internal
        view
        returns (Attestation memory a)
    {
        a.recipient = to;
        a.request = AttNetworkRequest(QuakeProof.url(z, from, end), "", "GET", "");
        a.reponseResolve = new AttNetworkResponseResolve[](1);
        a.reponseResolve[0] = AttNetworkResponseResolve("count", "", "$.count");
        a.data = string.concat('{"count":"', vm.toString(n), '"}');
        a.attConditions = QuakeProof.CONDITIONS;
        a.timestamp = uint64(vm.getBlockTimestamp() * 1000);
        a.additionParams = QuakeProof.PARAMS;
        sign(a);
    }

    function sign(Attestation memory a) internal view {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(KEY, h.hash(a));
        a.signatures = new bytes[](1);
        a.signatures[0] = abi.encodePacked(r, s, v);
    }

    function history(address to, uint256 n) internal view returns (Attestation memory) {
        uint32 d = uint32(vm.getBlockTimestamp() / 1 days);
        return att(to, tokyo, d - 3650, d, n);
    }

    function buy(uint96 payout, uint256 n) internal returns (uint256 id) {
        Attestation memory a = history(ana, n);
        vm.prank(ana);
        id = t.buy(tokyo, 7, payout, type(uint256).max, D, a);
    }

    function expectBuy(bytes4 err, QuakeProof.Zone memory z, uint16 days_, uint96 payout, uint256 max, uint32 day, Attestation memory a)
        internal
    {
        vm.prank(ana);
        vm.expectRevert(err);
        t.buy(z, days_, payout, max, day, a);
    }

    // ---- text and price -----------------------------------------------------------------------

    function test_url() public view {
        assertEq(
            h.url(QuakeProof.Zone(-12, -18000, 300, 50), D - 3650, D),
            "https://earthquake.usgs.gov/fdsnws/event/1/count?format=geojson&eventtype=earthquake&reviewstatus=reviewed&starttime=2016-12-25&endtime=2026-12-23&latitude=-0.12&longitude=-180.00&maxradiuskm=300&minmagnitude=5.0"
        );
    }

    function test_text() public view {
        assertEq(h.date(0), "1970-01-01");
        assertEq(h.date(19782), "2024-02-29");
        assertEq(h.fixed2(5), "0.05");
        assertEq(h.fixed2(-1205), "-12.05");
        assertEq(h.fixed2(0), "0.00");
    }

    /// Turned back into a day number by the inverse formula.
    function testFuzz_date(uint32 d) public view {
        d = uint32(bound(d, 0, 60000));
        (uint256 y, uint256 m, uint256 dd) = parse(h.date(d));
        // days_from_civil, the inverse
        if (m <= 2) y -= 1;
        uint256 yoe = y % 400;
        uint256 doy = (153 * (m > 2 ? m - 3 : m + 9) + 2) / 5 + dd - 1;
        assertEq((y / 400) * 146097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719468, d);
    }

    function parse(string memory s) internal pure returns (uint256 y, uint256 m, uint256 d) {
        string[] memory p = vm.split(s, "-");
        return (vm.parseUint(p[0]), vm.parseUint(p[1]), vm.parseUint(p[2]));
    }

    function test_premium() public {
        // 175 quakes in ten years, 7 days, 1000: 1000 * (175*7/3650*1.3 + 0.01)
        assertApproxEqAbs(t.premiumFor(1000e18, 175, 7), 446.301369863013698630e18, 10);
        assertEq(t.premiumFor(1000e18, 0, 7), 10e18);
        vm.expectRevert(Tremor.TooShaky.selector);
        t.premiumFor(1000e18, 200, 7);
    }

    // ---- buying -------------------------------------------------------------------------------

    function test_buy() public {
        uint256 id = buy(1000e18, 0);
        Tremor.Policy memory p = t.get(id);
        assertEq(p.holder, ana);
        assertEq(p.fromDay, D + 1);
        assertEq(p.toDay, D + 8);
        assertEq(p.premium, 10e18);
        assertEq(t.assets(), 10_010e18);
        assertEq(t.locked(), 1000e18);
        assertEq(tok.balanceOf(address(t)), t.assets());
    }

    function test_buy_yesterdaysHistoryIsFine() public {
        Attestation memory a = att(ana, tokyo, D - 3651, D - 1, 0);
        vm.prank(ana);
        t.buy(tokyo, 7, 1000e18, 10e18, D - 1, a);
    }

    function test_buy_refusesBadTerms() public {
        Attestation memory a = history(ana, 0);
        bytes4 bad = Tremor.Bad.selector;
        expectBuy(bad, tokyo, 0, 1000e18, 1e30, D, a);
        expectBuy(bad, tokyo, 91, 1000e18, 1e30, D, a);
        expectBuy(bad, tokyo, 7, 1, 1e30, D, a);
        expectBuy(bad, tokyo, 7, 1000e18, 1e30, D - 2, a);
        expectBuy(bad, tokyo, 7, 1000e18, 1e30, D + 1, a);
        expectBuy(bad, QuakeProof.Zone(9001, 0, 300, 50), 7, 1000e18, 1e30, D, a);
        expectBuy(bad, QuakeProof.Zone(0, -18001, 300, 50), 7, 1000e18, 1e30, D, a);
        expectBuy(bad, QuakeProof.Zone(0, 0, 49, 50), 7, 1000e18, 1e30, D, a);
        expectBuy(bad, QuakeProof.Zone(0, 0, 1001, 50), 7, 1000e18, 1e30, D, a);
        expectBuy(bad, QuakeProof.Zone(0, 0, 300, 44), 7, 1000e18, 1e30, D, a);
    }

    function test_buy_refusesOtherQuestions() public {
        bytes4 wrong = QuakeProof.WrongRequest.selector;
        // history of a quieter place, a smaller circle, a bigger magnitude, a shorter window
        expectBuy(wrong, tokyo, 7, 1000e18, 1e30, D, att(ana, QuakeProof.Zone(5150, -12, 300, 50), D - 3650, D, 0));
        expectBuy(wrong, tokyo, 7, 1000e18, 1e30, D, att(ana, QuakeProof.Zone(3568, 13965, 50, 50), D - 3650, D, 0));
        expectBuy(wrong, tokyo, 7, 1000e18, 1e30, D, att(ana, QuakeProof.Zone(3568, 13965, 300, 80), D - 3650, D, 0));
        expectBuy(wrong, tokyo, 7, 1000e18, 1e30, D, att(ana, tokyo, D - 1, D, 0));
    }

    function test_buy_refusesBadProofs() public {
        expectBuy(Tremor.NotRecipient.selector, tokyo, 7, 1000e18, 1e30, D, history(bo, 0));
        Attestation memory a = history(ana, 0);
        a.timestamp -= 3601_000;
        sign(a);
        expectBuy(Tremor.StaleProof.selector, tokyo, 7, 1000e18, 1e30, D, a);
        a = history(ana, 0);
        a.timestamp += 120_000;
        sign(a);
        expectBuy(Tremor.StaleProof.selector, tokyo, 7, 1000e18, 1e30, D, a);
        a = history(ana, 175);
        a.data = '{"count":"0"}'; // not re-signed
        expectBuy(QuakeProof.WrongAttestor.selector, tokyo, 7, 1000e18, 1e30, D, a);
        a = history(ana, 0);
        a.attConditions = '[{"op":"REVEAL_STRING","field":"$.maxAllowed","reveal_id":"count"}]';
        sign(a);
        expectBuy(QuakeProof.WrongConditions.selector, tokyo, 7, 1000e18, 1e30, D, a);
        a = history(ana, 0);
        a.reponseResolve[0].parsePath = "$.maxAllowed";
        sign(a);
        expectBuy(QuakeProof.WrongResolves.selector, tokyo, 7, 1000e18, 1e30, D, a);
        a = history(ana, 0);
        a.request.header = '{"X":"1"}';
        sign(a);
        expectBuy(QuakeProof.WrongRequest.selector, tokyo, 7, 1000e18, 1e30, D, a);
        string[5] memory data = ['{"count":""}', '{"count":"1x"}', '{"count":"-1"}', '{"count":"0"} ', '{"other":"0"}'];
        for (uint256 i; i < data.length; ++i) {
            a = history(ana, 0);
            a.data = data[i];
            sign(a);
            expectBuy(QuakeProof.BadData.selector, tokyo, 7, 1000e18, 1e30, D, a);
        }
    }

    function test_buy_refusesHighPrice() public {
        expectBuy(Tremor.PriceMoved.selector, tokyo, 7, 1000e18, 10e18, D, history(ana, 1));
        expectBuy(Tremor.TooShaky.selector, tokyo, 7, 1000e18, 1e30, D, history(ana, 5000));
    }

    function test_buy_limits() public {
        expectBuy(Tremor.PoolTooSmall.selector, tokyo, 7, 2001e18, 1e30, D, history(ana, 0));
        for (uint256 i; i < 4; ++i) buy(2000e18, 0);
        // 8000 locked of just over 10000: the premiums leave room for a little, not for 100
        expectBuy(Tremor.PoolTooSmall.selector, tokyo, 7, 100e18, 1e30, D, history(ana, 0));
    }

    // ---- claiming -----------------------------------------------------------------------------

    function test_claim() public {
        uint256 id = buy(1000e18, 0);
        uint256 before = tok.balanceOf(ana);
        vm.warp((uint256(D) + 3) * 1 days);
        Attestation memory a = att(bo, tokyo, D + 1, D + 8, 2);
        vm.prank(bo); // anyone can submit it
        t.claim(id, a);
        assertEq(tok.balanceOf(ana) - before, 1000e18);
        assertEq(t.locked(), 0);
        assertEq(t.assets(), 9010e18);
        assertEq(tok.balanceOf(address(t)), t.assets());
        vm.expectRevert(Tremor.WrongState.selector);
        t.claim(id, a);
    }

    function test_claim_refusals() public {
        uint256 id = buy(1000e18, 0);
        vm.warp((uint256(D) + 3) * 1 days);
        Attestation memory a = att(bo, tokyo, D + 1, D + 8, 0);
        vm.expectRevert(Tremor.NoQuake.selector);
        t.claim(id, a);
        a = att(bo, tokyo, D, D + 8, 1); // a day too early: the quake before the cover
        vm.expectRevert(QuakeProof.WrongRequest.selector);
        t.claim(id, a);
        a = att(ana, tokyo, D - 3650, D, 175); // the price proof is not a claim
        vm.expectRevert(QuakeProof.WrongRequest.selector);
        t.claim(id, a);
        a = att(bo, tokyo, D + 1, D + 8, 1);
        vm.warp(t.deadline(id));
        vm.expectRevert(Tremor.TooLate.selector);
        t.claim(id, a);
        vm.expectRevert(Tremor.Bad.selector);
        t.claim(99, a);
    }

    function test_expire() public {
        uint256 id = buy(1000e18, 0);
        vm.expectRevert(Tremor.TooEarly.selector);
        t.expire(id);
        vm.warp(t.deadline(id));
        t.expire(id);
        assertEq(t.locked(), 0);
        vm.expectRevert(Tremor.WrongState.selector);
        t.expire(id);
    }

    // ---- the pool -----------------------------------------------------------------------------

    function test_pool_earnsPremiums() public {
        uint256 id = buy(1000e18, 0);
        vm.warp(t.deadline(id));
        t.expire(id);
        vm.prank(lp);
        assertEq(t.remove(10_000e18), 10_010e18);
        assertEq(t.totalShares(), 0);
        vm.prank(lp2); // an emptied pool can start again
        t.add(5e18);
        assertEq(t.sharesOf(lp2), 5e18);
    }

    function test_pool_leavingEarlyDoesNotDodgeTheLoss() public {
        vm.prank(lp2);
        t.add(10_000e18);
        uint256 id = buy(2000e18, 0); // premium 20, assets 20020
        vm.warp((uint256(D) + 3) * 1 days);
        vm.prank(lp2);
        uint256 out = t.remove(10_000e18);
        assertEq(out, 9010e18); // half of 20020 - 2000
        t.claim(id, att(bo, tokyo, D + 1, D + 8, 1));
        vm.prank(lp);
        assertEq(t.remove(10_000e18), 9010e18); // the one who stayed gets the same
    }

    function test_pool_cannotStrandPolicies() public {
        for (uint256 i; i < 4; ++i) buy(2000e18, 0);
        vm.prank(lp);
        vm.expectRevert(Tremor.PoolTooSmall.selector);
        t.remove(10_000e18);
    }

    function test_pool_refusals() public {
        vm.startPrank(lp2);
        vm.expectRevert(Tremor.Bad.selector);
        t.add(1);
        vm.expectRevert(Tremor.Bad.selector);
        t.remove(1);
        vm.stopPrank();
    }

    /// Whatever the order of events, the contract holds what it says and can pay every open policy.
    function testFuzz_solvent(uint96[6] memory pay, uint8 fate, uint256 out) public {
        uint256[] memory ids = new uint256[](6);
        for (uint256 i; i < 6; ++i) {
            uint256 room = t.assets() * 8 / 10 - t.locked();
            uint256 cap = room < t.assets() / 5 ? room : t.assets() / 5;
            if (cap < 1e18) return;
            ids[i] = buy(uint96(bound(pay[i], 1e18, cap)), i * 10);
        }
        vm.prank(lp);
        try t.remove(bound(out, 1, 10_000e18)) {} catch {}
        assertEq(tok.balanceOf(address(t)), t.assets());
        assertGe(t.assets(), t.locked());
        Attestation memory a = att(bo, tokyo, D + 1, D + 8, 1);
        for (uint256 i; i < 6; ++i) if (fate & (1 << i) != 0) t.claim(ids[i], a);
        vm.warp(t.deadline(0));
        for (uint256 i; i < 6; ++i) if (fate & (1 << i) == 0) t.expire(ids[i]);
        assertEq(t.locked(), 0);
        assertEq(tok.balanceOf(address(t)), t.assets());
    }
}
