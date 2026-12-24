// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {QuakeProof, Attestation, AttNetworkRequest, AttNetworkResponseResolve, Attestor} from "../src/QuakeProof.sol";
import {Tremor, IERC20} from "../src/Tremor.sol";
import {DemoToken} from "../src/demo/DemoToken.sol";

/// A real attestation from Primus's production attestor, unedited: ten years of M5.0+ quakes
/// within 300 km of Tokyo, asked for through the live site on 2026-12-24 (UTC).
contract RealProofTest is Test {
    address constant ATTESTOR = 0x5Ed3176045F68617B0958a61ac1868875C98C14d;
    uint32 constant TODAY = 20811; // 2026-12-24
    QuakeProof.Zone tokyo = QuakeProof.Zone(3568, 13965, 300, 50);
    DemoToken tok;
    Tremor t;
    Attestation a;

    function setUp() public {
        string memory j = vm.readFile("test/fixtures/usgs-tokyo.json");
        a.recipient = vm.parseJsonAddress(j, ".recipient");
        a.request = AttNetworkRequest(
            vm.parseJsonString(j, ".request.url"),
            vm.parseJsonString(j, ".request.header"),
            vm.parseJsonString(j, ".request.method"),
            vm.parseJsonString(j, ".request.body")
        );
        a.reponseResolve.push(
            AttNetworkResponseResolve(
                vm.parseJsonString(j, ".reponseResolve[0].keyName"),
                vm.parseJsonString(j, ".reponseResolve[0].parseType"),
                vm.parseJsonString(j, ".reponseResolve[0].parsePath")
            )
        );
        a.data = vm.parseJsonString(j, ".data");
        a.attConditions = vm.parseJsonString(j, ".attConditions");
        a.timestamp = uint64(vm.parseJsonUint(j, ".timestamp"));
        a.additionParams = vm.parseJsonString(j, ".additionParams");
        a.attestors.push(
            Attestor(vm.parseJsonAddress(j, ".attestors[0].attestorAddr"), vm.parseJsonString(j, ".attestors[0].url"))
        );
        a.signatures.push(vm.parseJsonBytes(j, ".signatures[0]"));

        vm.warp(a.timestamp / 1000 + 60);
        tok = new DemoToken();
        t = new Tremor(IERC20(address(tok)), ATTESTOR);
        tok.mint(address(this), 10_000e18);
        tok.approve(address(t), type(uint256).max);
        t.add(10_000e18);
        tok.mint(a.recipient, 1000e18);
        vm.prank(a.recipient);
        tok.approve(address(t), type(uint256).max);
    }

    function test_realProof_buysCover() public {
        vm.prank(a.recipient);
        uint256 id = t.buy(tokyo, 7, 1000e18, type(uint256).max, TODAY, a);
        assertEq(t.get(id).holder, a.recipient);
        assertEq(t.get(id).premium, t.premiumFor(1000e18, 175, 7)); // 175 quakes, as signed
    }

    function test_realProof_changedCountIsRefused() public {
        a.data = '{"count":"0"}';
        vm.prank(a.recipient);
        vm.expectRevert(QuakeProof.WrongAttestor.selector);
        t.buy(tokyo, 7, 1000e18, type(uint256).max, TODAY, a);
    }
}
