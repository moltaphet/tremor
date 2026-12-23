// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Script} from "forge-std/Script.sol";
import {Tremor, IERC20} from "../src/Tremor.sol";
import {DemoToken} from "../src/demo/DemoToken.sol";

/// Deploys a LOCAL demo on anvil. Its attestor is anvil account 9, which the dev server uses to sign
/// real USGS counts in place of Primus. Never use this key elsewhere.
contract Local is Script {
    uint256 constant DEPLOYER = 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80; // anvil 0
    address constant LOCAL_ATTESTOR = 0xa0Ee7A142d267C1f36714E4a8F75612F20a79720; // anvil 9

    function run() external {
        vm.startBroadcast(DEPLOYER);
        DemoToken token = new DemoToken();
        Tremor t = new Tremor(IERC20(address(token)), LOCAL_ATTESTOR);
        token.mint(vm.addr(DEPLOYER), 20_000e18);
        token.approve(address(t), type(uint256).max);
        t.add(20_000e18);
        vm.stopBroadcast();
        string memory j = "d";
        vm.serializeUint(j, "chainId", block.chainid);
        vm.serializeAddress(j, "token", address(token));
        vm.writeJson(vm.serializeAddress(j, "tremor", address(t)), "../app/public/deployment.json");
    }
}
