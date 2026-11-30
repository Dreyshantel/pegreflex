// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test, Vm} from "forge-std/Test.sol";
import {IReactive} from "@reactive/src/interfaces/IReactive.sol";
import {ISystemContract} from "@reactive/src/interfaces/ISystemContract.sol";
import {RiskOracle} from "../src/RiskOracle.sol";
import {ReflexReactive} from "../src/ReflexReactive.sol";
import {ReflexVault} from "../src/ReflexVault.sol";
import {MockToken} from "../src/mocks/MockToken.sol";
import {MockSwap} from "../src/mocks/MockSwap.sol";

/// @dev Stands in for the Reactive system contract at 0x8888…8888 and for the
///      callback proxy on destination chains. Records callback requests.
contract MockSystem {
    struct Sub {
        uint256 chainId;
        address origin;
        uint256 topic0;
    }

    Sub[] public subs;
    ISystemContract.CallbackConfiguration_V_1_0[] internal _callbacks;

    receive() external payable {}

    function subscribe(uint256 chainId, address origin, uint256 topic0, uint256, uint256, uint256) external {
        subs.push(Sub(chainId, origin, topic0));
    }

    function unsubscribe(uint256, address, uint256, uint256, uint256, uint256) external {}

    function requestCallbackV_1_0(ISystemContract.CallbackConfiguration_V_1_0 memory config) external {
        _callbacks.push(config);
    }

    function debt(address) external pure returns (uint256) {
        return 0;
    }

    function depositTo(address) external payable {}

    function callbackCount() external view returns (uint256) {
        return _callbacks.length;
    }

    function callbackAt(uint256 i) external view returns (ISystemContract.CallbackConfiguration_V_1_0 memory) {
        return _callbacks[i];
    }

    function subCount() external view returns (uint256) {
        return subs.length;
    }

    fallback() external payable {}
}

contract PegReflexTest is Test {
    address constant SYSTEM = 0x8888888888888888888888888888888888888888;
    uint256 constant ORIGIN = 84532; // Base Sepolia
    uint256 constant UNICHAIN = 1301;
    uint256 constant TOPIC = uint256(keccak256("RiskSignal(address,address,bytes32,uint256,uint256,uint256)"));

    RiskOracle oracle;
    ReflexReactive reactive;
    MockSystem sys;
    MockSystem proxy;
    MockToken risk;
    MockToken safe;
    MockSwap desk;
    ReflexVault vault;

    address agentA = makeAddr("agentA");
    address agentB = makeAddr("agentB");
    address user = makeAddr("user");
    bytes32 constant MODEL = keccak256("mlp-v1");

    function setUp() public {
        vm.warp(1_700_000_000);

        // Reactive side
        vm.etch(SYSTEM, address(new MockSystem()).code);
        sys = MockSystem(payable(SYSTEM));
        oracle = new RiskOracle(agentA);
        reactive = new ReflexReactive(ORIGIN, address(oracle), 7000, 3000, 1, 600, 30);

        // Destination side
        proxy = new MockSystem();
        risk = new MockToken("Reflex USD", "rUSD");
        safe = new MockToken("Safe USD", "sUSD");
        desk = new MockSwap();
        desk.setRate(address(risk), address(safe), 0.99e8);
        desk.setRate(address(safe), address(risk), 1e8);
        safe.mint(address(desk), 1_000_000 ether);
        risk.mint(address(desk), 1_000_000 ether);

        vm.prank(user);
        vault = new ReflexVault(address(proxy), address(reactive), address(risk), address(risk), address(safe), address(desk), true);

        reactive.addDestination(ORIGIN, address(vault));
        reactive.addDestination(UNICHAIN, makeAddr("unichainVault"));

        risk.mint(user, 1000 ether);
        vm.startPrank(user);
        risk.approve(address(vault), type(uint256).max);
        vault.deposit(1000 ether);
        vm.stopPrank();
    }

    // ---------------------------------------------------------------- helpers

    function _log(address reporter, uint256 score, uint256 ts) internal view returns (IReactive.LogRecord memory l) {
        l.chainId = ORIGIN;
        l.contractAddress = address(oracle);
        l.topic0 = TOPIC;
        l.topic1 = uint256(uint160(address(risk)));
        l.topic2 = uint256(uint160(reporter));
        l.topic3 = uint256(MODEL);
        l.data = abi.encode(score, uint256(0.97e8), ts);
        l.opCode = 4;
    }

    function _react(address reporter, uint256 score, uint256 ts) internal {
        vm.prank(SYSTEM);
        reactive.react(_log(reporter, score, ts));
    }

    function _deliver(uint256 i) internal {
        ISystemContract.CallbackConfiguration_V_1_0 memory cb = sys.callbackAt(i);
        bytes memory payload = cb.payload;
        // The callback proxy overwrites the first argument with the reactive contract.
        address r = address(reactive);
        assembly {
            mstore(add(payload, 36), r)
        }
        vm.prank(address(proxy));
        (bool ok, bytes memory ret) = cb.recipient.call(payload);
        require(ok, string(ret));
    }

    // ------------------------------------------------------------------ oracle

    function test_oracleEmitsSignalMatchingSubscription() public {
        vm.recordLogs();
        vm.prank(agentA);
        oracle.postSignal(address(risk), 8123, 0.97e8, MODEL);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 1);
        assertEq(uint256(logs[0].topics[0]), TOPIC);
        assertEq(address(uint160(uint256(logs[0].topics[1]))), address(risk));
        (uint256 score,, uint256 ts) = abi.decode(logs[0].data, (uint256, uint256, uint256));
        assertEq(score, 8123);
        assertEq(ts, block.timestamp);
    }

    function test_oracleRejectsStrangers() public {
        vm.expectRevert(RiskOracle.NotReporter.selector);
        oracle.postSignal(address(risk), 100, 1e8, MODEL);
    }

    // ---------------------------------------------------------------- reactive

    function test_subscribesOnDeploy() public view {
        assertEq(sys.subCount(), 1);
        (uint256 chainId, address origin, uint256 topic0) = sys.subs(0);
        assertEq(chainId, ORIGIN);
        assertEq(origin, address(oracle));
        assertEq(topic0, TOPIC);
    }

    function test_onlySystemCanReact() public {
        vm.expectRevert();
        reactive.react(_log(agentA, 9000, block.timestamp));
    }

    function test_calmSignalDoesNothing() public {
        _react(agentA, 1200, block.timestamp);
        assertEq(sys.callbackCount(), 0);
    }

    function test_elevatedSignalFansOutToEveryChain() public {
        _react(agentA, 9100, block.timestamp);
        assertEq(sys.callbackCount(), 2);
        assertEq(sys.callbackAt(0).chainId, ORIGIN);
        assertEq(sys.callbackAt(1).chainId, UNICHAIN);
        (ReflexReactive.RiskState s,, uint32 n,) = reactive.assetState(address(risk));
        assertEq(uint8(s), uint8(ReflexReactive.RiskState.PROTECTED));
        assertEq(n, 1);
    }

    function test_hysteresisBandDoesNotFlap() public {
        _react(agentA, 9100, block.timestamp);
        vm.warp(block.timestamp + 60);
        _react(agentA, 5000, block.timestamp); // between exit and enter: hold
        assertEq(sys.callbackCount(), 2);
        vm.warp(block.timestamp + 60);
        _react(agentA, 2000, block.timestamp); // calm: release
        assertEq(sys.callbackCount(), 4);
    }

    function test_cooldownUsesTimestamps() public {
        _react(agentA, 9100, block.timestamp);
        vm.warp(block.timestamp + 10); // < 30s cooldown
        _react(agentA, 1000, block.timestamp);
        assertEq(sys.callbackCount(), 2, "released during cooldown");
        vm.warp(block.timestamp + 30);
        _react(agentA, 1000, block.timestamp);
        assertEq(sys.callbackCount(), 4);
    }

    function test_quorumNeedsTwoModels() public {
        reactive.setPolicy(7000, 3000, 2, 600, 30);
        _react(agentA, 9500, block.timestamp);
        assertEq(sys.callbackCount(), 0, "one model is not enough");
        vm.warp(block.timestamp + 5);
        _react(agentB, 8000, block.timestamp);
        assertEq(sys.callbackCount(), 2);
    }

    function test_staleReadingsDropOutOfQuorum() public {
        reactive.setPolicy(7000, 3000, 2, 600, 30);
        _react(agentA, 9500, block.timestamp);
        vm.warp(block.timestamp + 601);
        _react(agentB, 9500, block.timestamp);
        assertEq(sys.callbackCount(), 0, "stale reading counted");
    }

    function test_outOfOrderReadingIgnored() public {
        uint256 t = block.timestamp;
        _react(agentA, 1000, t + 10);
        _react(agentA, 9900, t); // older, arrives late
        assertEq(sys.callbackCount(), 0);
    }

    function test_ignoresForeignLogs() public {
        IReactive.LogRecord memory l = _log(agentA, 9900, block.timestamp);
        l.contractAddress = address(0xBEEF);
        vm.prank(SYSTEM);
        reactive.react(l);
        assertEq(sys.callbackCount(), 0);
    }

    function test_badPolicyReverts() public {
        vm.expectRevert(ReflexReactive.BadPolicy.selector);
        reactive.setPolicy(3000, 7000, 1, 600, 30);
    }

    // ------------------------------------------------------------------- vault

    function test_fullLoopProtectsAndReenters() public {
        vm.warp(block.timestamp + 1);
        _react(agentA, 9100, block.timestamp - 1);
        _deliver(0);

        assertEq(uint8(vault.mode()), uint8(ReflexVault.Mode.PROTECTED));
        (uint256 r, uint256 s) = vault.balances();
        assertEq(r, 0);
        assertEq(s, 990 ether);
        assertEq(vault.lastLatency(), 1);

        vm.warp(block.timestamp + 120);
        _react(agentA, 500, block.timestamp);
        _deliver(2);
        assertEq(uint8(vault.mode()), uint8(ReflexVault.Mode.ACTIVE));
        (r, s) = vault.balances();
        assertEq(r, 990 ether);
        assertEq(s, 0);
    }

    function test_vaultRejectsWrongReactiveSender() public {
        vm.prank(address(proxy));
        vm.expectRevert();
        vault.onRiskState(address(0xBAD), address(risk), 1, 9000, MODEL, uint64(block.timestamp));
    }

    function test_vaultRejectsDirectCalls() public {
        vm.expectRevert();
        vault.onRiskState(address(reactive), address(risk), 1, 9000, MODEL, uint64(block.timestamp));
    }

    function test_vaultIgnoresOtherAssets() public {
        vm.prank(address(proxy));
        vault.onRiskState(address(reactive), address(0xCAFE), 1, 9000, MODEL, uint64(block.timestamp));
        assertEq(uint8(vault.mode()), uint8(ReflexVault.Mode.ACTIVE));
    }

    function test_failedSwapStillFlipsMode() public {
        desk.setRate(address(risk), address(safe), 0); // desk refuses
        vm.prank(address(proxy));
        vault.onRiskState(address(reactive), address(risk), 1, 9000, MODEL, uint64(block.timestamp));
        assertEq(uint8(vault.mode()), uint8(ReflexVault.Mode.PROTECTED));
        (uint256 r,) = vault.balances();
        assertEq(r, 1000 ether);
    }

    function test_manualPanicButton() public {
        vm.prank(user);
        vault.protectNow();
        assertEq(uint8(vault.mode()), uint8(ReflexVault.Mode.PROTECTED));
    }
}
