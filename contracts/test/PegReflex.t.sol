// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test, Vm} from "forge-std/Test.sol";
import {IReactive} from "@reactive/src/interfaces/IReactive.sol";
import {ISystemContract} from "@reactive/src/interfaces/ISystemContract.sol";
import {RiskOracle} from "../src/RiskOracle.sol";
import {ReflexReactive} from "../src/ReflexReactive.sol";
import {ReflexVault} from "../src/ReflexVault.sol";
import {AssessmentDesk} from "../src/AssessmentDesk.sol";
import {PriceFeed} from "../src/PriceFeed.sol";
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
    uint256 constant SIGNAL_TOPIC = uint256(keccak256("RiskSignal(address,address,bytes32,uint256,uint256,uint256)"));
    uint256 constant PRICE_TOPIC = uint256(keccak256("AnswerUpdated(int256,uint256,uint256)"));
    bytes4 constant ON_RISK = bytes4(keccak256("onRiskState(address,address,uint8,uint16,bytes32,uint64)"));
    bytes4 constant ON_ASSESS = bytes4(keccak256("onAssessmentRequest(address,address,uint256,uint16,uint64)"));

    RiskOracle oracle;
    PriceFeed feed;
    ReflexReactive reactive;
    MockSystem sys;
    MockSystem proxy;
    MockToken risk;
    MockToken safe;
    MockSwap desk;
    ReflexVault vault;
    AssessmentDesk assess;

    address mlp = makeAddr("mlp");
    address naive = makeAddr("naive");
    address user = makeAddr("user");
    address uniVault = makeAddr("uniVault");
    bytes32 constant MODEL = keccak256("mlp-v1");
    uint256 round;

    function setUp() public {
        vm.warp(1_700_000_000);

        vm.etch(SYSTEM, address(new MockSystem()).code);
        sys = MockSystem(payable(SYSTEM));
        proxy = new MockSystem();

        risk = new MockToken("Reflex USD", "rUSD");
        safe = new MockToken("Safe USD", "sUSD");
        desk = new MockSwap();
        desk.setRate(address(risk), address(safe), 0.99e8);
        desk.setRate(address(safe), address(risk), 1e8);
        safe.mint(address(desk), 1_000_000 ether);
        risk.mint(address(desk), 1_000_000 ether);

        oracle = new RiskOracle(mlp);
        feed = new PriceFeed("rUSD / USD");
        reactive = new ReflexReactive(ORIGIN, address(oracle), address(feed), address(risk));

        vm.prank(user);
        vault = new ReflexVault(address(proxy), address(reactive), address(risk), address(risk), address(safe), address(desk), true);
        assess = new AssessmentDesk(address(proxy), address(reactive));

        reactive.addDestination(ORIGIN, address(vault));
        reactive.addDestination(UNICHAIN, uniVault);
        reactive.setAssessmentDesk(ORIGIN, address(assess));

        risk.mint(user, 1000 ether);
        vm.startPrank(user);
        risk.approve(address(vault), type(uint256).max);
        vault.deposit(1000 ether);
        vm.stopPrank();
    }

    // ---------------------------------------------------------------- helpers

    function _signal(address reporter, uint256 score) internal {
        IReactive.LogRecord memory l;
        l.chainId = ORIGIN;
        l.contractAddress = address(oracle);
        l.topic0 = SIGNAL_TOPIC;
        l.topic1 = uint256(uint160(address(risk)));
        l.topic2 = uint256(uint160(reporter));
        l.topic3 = uint256(MODEL);
        l.data = abi.encode(score, uint256(0.99e8), block.timestamp);
        vm.prank(SYSTEM);
        reactive.react(l);
    }

    function _price(uint256 priceE8) internal {
        IReactive.LogRecord memory l;
        l.chainId = ORIGIN;
        l.contractAddress = address(feed);
        l.topic0 = PRICE_TOPIC;
        l.topic1 = priceE8;
        l.topic2 = ++round;
        l.data = abi.encode(block.timestamp);
        vm.prank(SYSTEM);
        reactive.react(l);
    }

    function _rep(address r) internal view returns (uint256 rep) {
        (uint16 v,,,,) = reactive.reputation(r);
        return v;
    }

    function _count(bytes4 sel) internal view returns (uint256 n) {
        for (uint256 i; i < sys.callbackCount(); ++i) {
            bytes memory p = sys.callbackAt(i).payload;
            if (bytes4(p) == sel) ++n;
        }
    }

    function _deliver(uint256 i) internal {
        ISystemContract.CallbackConfiguration_V_1_0 memory cb = sys.callbackAt(i);
        bytes memory payload = cb.payload;
        address r = address(reactive);
        assembly {
            mstore(add(payload, 36), r)
        }
        vm.prank(address(proxy));
        (bool ok, bytes memory ret) = cb.recipient.call(payload);
        require(ok, string(ret));
    }

    function _skip(uint256 s) internal {
        vm.warp(block.timestamp + s);
    }

    // ------------------------------------------------------------- deployment

    function test_subscribesToSignalsAndPrices() public view {
        assertEq(sys.subCount(), 2);
        (uint256 c0, address o0, uint256 t0) = sys.subs(0);
        (uint256 c1, address o1, uint256 t1) = sys.subs(1);
        assertEq(c0, ORIGIN);
        assertEq(o0, address(oracle));
        assertEq(t0, SIGNAL_TOPIC);
        assertEq(c1, ORIGIN);
        assertEq(o1, address(feed));
        assertEq(t1, PRICE_TOPIC);
    }

    function test_feedEmitsChainlinkEvent() public {
        vm.recordLogs();
        feed.updateAnswer(0.995e8);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(uint256(logs[0].topics[0]), PRICE_TOPIC);
        assertEq(uint256(logs[0].topics[1]), 0.995e8);
        (, int256 answer,,,) = feed.latestRoundData();
        assertEq(answer, 0.995e8);
    }

    function test_onlySystemCanReact() public {
        IReactive.LogRecord memory l;
        vm.expectRevert();
        reactive.react(l);
    }

    // -------------------------------------------------------------- decisions

    function test_alarmFansOutToEveryChain() public {
        _signal(mlp, 9100);
        assertEq(_count(ON_RISK), 2);
        assertEq(sys.callbackAt(0).chainId, ORIGIN);
        assertEq(sys.callbackAt(1).chainId, UNICHAIN);
        assertEq(uint8(reactive.state()), uint8(ReflexReactive.RiskState.PROTECTED));
    }

    function test_hysteresisHoldsInsideBand() public {
        _signal(mlp, 9100);
        _skip(60);
        _signal(mlp, 5000);
        assertEq(_count(ON_RISK), 2, "released inside the band");
        _skip(60);
        _signal(mlp, 2000);
        assertEq(_count(ON_RISK), 4);
    }

    function test_cooldownUsesTimestamps() public {
        _signal(mlp, 9100);
        _skip(10);
        _signal(mlp, 1000);
        assertEq(_count(ON_RISK), 2, "released during cooldown");
        _skip(30);
        _signal(mlp, 1000);
        assertEq(_count(ON_RISK), 4);
    }

    function test_staleReadingsDoNotVote() public {
        reactive.setPolicy(ReflexReactive.Policy(7000, 3000, 12000, 5000, 120, 30));
        _signal(mlp, 9500);
        _skip(121);
        _signal(naive, 9500);
        assertEq(_count(ON_RISK), 0, "stale reading counted");
    }

    function test_twoModelsNeededWhenQuorumHigh() public {
        reactive.setPolicy(ReflexReactive.Policy(7000, 3000, 12000, 5000, 120, 30));
        _signal(mlp, 9500);
        assertEq(_count(ON_RISK), 0, "one model was enough");
        _signal(naive, 8000);
        assertEq(_count(ON_RISK), 2);
    }

    // ---------------------------------------------------------------- grading

    function test_falseAlarmCostsReputation() public {
        _signal(naive, 9500); // alarm
        uint256 before = _rep(naive);
        _skip(5);
        _price(0.996e8); // peg holds
        _skip(20); // horizon passes
        _price(0.999e8);
        assertLt(_rep(naive), before);
        (, , uint32 fa,,) = reactive.reputation(naive);
        assertEq(fa, 1);
    }

    function test_repeatedAlarmIsGradedOnce() public {
        _signal(naive, 9500);
        _signal(naive, 9500); // same call, posted twice
        _skip(25);
        _price(0.999e8);
        (,, uint32 fa,,) = reactive.reputation(naive);
        assertEq(fa, 1);
        assertEq(_rep(naive), 4900);
    }

    function test_hitEarnsReputationImmediately() public {
        _signal(mlp, 9500);
        uint256 before = _rep(mlp);
        _skip(3);
        _price(0.97e8); // the peg breaks inside the horizon
        assertGt(_rep(mlp), before);
        (, uint32 hits,,,) = reactive.reputation(mlp);
        assertEq(hits, 1);
    }

    function test_missCostsReputation() public {
        _signal(mlp, 500); // all-clear
        uint256 before = _rep(mlp);
        _skip(5);
        _price(0.97e8); // ...and the peg breaks
        assertLt(_rep(mlp), before);
    }

    function test_revisedAllClearIsNotGraded() public {
        _signal(mlp, 500); // all-clear
        _skip(3);
        _signal(mlp, 5000); // the model changes its mind before the break
        _skip(3);
        _price(0.97e8);
        (,,, uint32 misses,) = reactive.reputation(mlp);
        assertEq(misses, 0);
    }

    function test_pricesBeforeTheCallDoNotGradeIt() public {
        _price(0.97e8);
        _signal(mlp, 9500); // same timestamp as the broken price
        (, uint32 hits,,,) = reactive.reputation(mlp);
        assertEq(hits, 0);
    }

    function test_alarmsAfterTheBreakEarnNothing() public {
        _price(0.97e8); // already broken
        _skip(1);
        _signal(mlp, 9500);
        _skip(1);
        _price(0.96e8);
        (, uint32 hits,,,) = reactive.reputation(mlp);
        assertEq(hits, 0, "rewarded for stating the obvious");
    }

    function test_discredited_model_cannot_trigger_protection() public {
        // First false alarm: the naive model alone protects (it starts trusted)...
        _signal(naive, 9500);
        assertEq(_count(ON_RISK), 2);
        _skip(5);
        _price(0.996e8);
        _skip(20);
        _price(0.999e8); // ...gets graded as a false alarm...
        assertLt(_rep(naive), 5000);
        _skip(10); // past the 30 s cooldown
        _signal(naive, 500);
        _signal(mlp, 500);
        assertEq(uint8(reactive.state()), uint8(ReflexReactive.RiskState.NORMAL));
        uint256 n = _count(ON_RISK);

        // ...so its next alarm is discounted and moves nothing.
        _skip(40);
        vm.recordLogs();
        _signal(naive, 9500);
        assertEq(_count(ON_RISK), n, "discredited model still triggered");
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool discounted;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] == ReflexReactive.AlarmDiscounted.selector) discounted = true;
        }
        assertTrue(discounted);

        // A trusted model still can.
        _signal(mlp, 9500);
        assertEq(_count(ON_RISK), n + 2);
    }

    function test_discountedAlarmDoesNotBlockRelease() public {
        _signal(naive, 9500); // protects, then gets graded as a false alarm
        assertEq(uint8(reactive.state()), uint8(ReflexReactive.RiskState.PROTECTED));
        _skip(5);
        _price(0.996e8);
        _skip(20);
        _price(0.999e8);
        _skip(10);
        _signal(naive, 9500); // still panicking, but discounted
        _signal(mlp, 500); // a trusted all-clear
        assertEq(uint8(reactive.state()), uint8(ReflexReactive.RiskState.NORMAL));
    }

    function _discredit(address r) internal {
        _signal(r, 9500);
        _skip(5);
        _price(0.996e8);
        _skip(20);
        _price(0.999e8); // graded as a false alarm
    }

    function test_failSafeReleaseWhenNoTrustedModelLeft() public {
        _discredit(mlp); // protects, then mlp is discredited
        _discredit(naive);
        assertLt(_rep(mlp), 5000);
        assertLt(_rep(naive), 5000);
        assertEq(uint8(reactive.state()), uint8(ReflexReactive.RiskState.PROTECTED));
        _skip(10);
        _signal(mlp, 500);
        assertEq(uint8(reactive.state()), uint8(ReflexReactive.RiskState.PROTECTED), "released while naive still panics");
        _signal(naive, 500); // every fresh reading is now calm
        assertEq(uint8(reactive.state()), uint8(ReflexReactive.RiskState.NORMAL), "deadlocked");
    }

    function test_discreditedModelsCannotProtectEvenTogether() public {
        _discredit(mlp);
        _discredit(naive);
        _skip(10);
        _signal(mlp, 500);
        _signal(naive, 500); // fail-safe release
        uint256 n = _count(ON_RISK);
        _skip(40);
        _signal(mlp, 9900);
        _signal(naive, 9900);
        assertEq(_count(ON_RISK), n, "discredited models protected");
    }

    function test_ownerCanWithdrawReact() public {
        vm.deal(address(reactive), 1 ether);
        address me = address(this);
        uint256 before = me.balance;
        reactive.withdraw(0.4 ether);
        assertEq(me.balance - before, 0.4 ether);
        vm.prank(user);
        vm.expectRevert(ReflexReactive.NotOwner.selector);
        reactive.withdraw(0.1 ether);
    }

    receive() external payable {}

    // ---------------------------------------------------------------- triggers

    function test_sharpMoveRequestsAssessment() public {
        _price(1e8);
        _skip(2);
        _price(0.996e8); // 40 bps in 2 s
        assertEq(_count(ON_ASSESS), 1);
        assertEq(reactive.assessments(), 1);
    }

    function test_calmPricesDoNotRequestAssessment() public {
        _price(1e8);
        _skip(2);
        _price(0.9999e8);
        _skip(2);
        _price(1.0001e8);
        assertEq(_count(ON_ASSESS), 0);
    }

    function test_assessmentCooldown() public {
        _price(1e8);
        _skip(1);
        _price(0.99e8);
        _skip(1);
        _price(0.98e8);
        assertEq(_count(ON_ASSESS), 1, "no cooldown");
        _skip(10);
        _price(0.97e8);
        assertEq(_count(ON_ASSESS), 2);
    }

    function test_assessmentDeskEmitsRequest() public {
        _price(1e8);
        _skip(1);
        _price(0.99e8);
        vm.recordLogs();
        _skip(1);
        _deliver(0);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs[0].topics[0], AssessmentDesk.AssessmentRequested.selector);
        assertEq(assess.requests(), 1);
    }

    function test_deskRejectsOthers() public {
        vm.prank(address(proxy));
        vm.expectRevert();
        assess.onAssessmentRequest(address(0xBAD), address(risk), 1e8, 10, uint64(block.timestamp));
        vm.expectRevert();
        assess.onAssessmentRequest(address(reactive), address(risk), 1e8, 10, uint64(block.timestamp));
    }

    // ------------------------------------------------------------------ vault

    function test_fullLoopProtectsAndReenters() public {
        _skip(1);
        _signal(mlp, 9100);
        _deliver(0);
        assertEq(uint8(vault.mode()), uint8(ReflexVault.Mode.PROTECTED));
        (uint256 r, uint256 s) = vault.balances();
        assertEq(r, 0);
        assertEq(s, 990 ether);

        _skip(120);
        _signal(mlp, 500);
        _deliver(2);
        assertEq(uint8(vault.mode()), uint8(ReflexVault.Mode.ACTIVE));
        (r, s) = vault.balances();
        assertEq(r, 990 ether);
    }

    function test_vaultRejectsWrongSender() public {
        vm.prank(address(proxy));
        vm.expectRevert();
        vault.onRiskState(address(0xBAD), address(risk), 1, 9000, MODEL, uint64(block.timestamp));
        vm.expectRevert();
        vault.onRiskState(address(reactive), address(risk), 1, 9000, MODEL, uint64(block.timestamp));
    }

    function test_failedSwapStillFlipsMode() public {
        desk.setRate(address(risk), address(safe), 0);
        vm.prank(address(proxy));
        vault.onRiskState(address(reactive), address(risk), 1, 9000, MODEL, uint64(block.timestamp));
        assertEq(uint8(vault.mode()), uint8(ReflexVault.Mode.PROTECTED));
    }

    function test_ignoresForeignLogs() public {
        IReactive.LogRecord memory l;
        l.chainId = ORIGIN;
        l.contractAddress = address(0xBEEF);
        l.topic0 = SIGNAL_TOPIC;
        vm.prank(SYSTEM);
        reactive.react(l);
        assertEq(sys.callbackCount(), 0);
    }

    function test_reactGasStaysUnderCap() public {
        // worst case: 4 reporters, full prediction slots, price ring full, fan-out
        address[4] memory rs = [mlp, naive, makeAddr("c"), makeAddr("d")];
        for (uint256 i; i < 4; ++i) {
            for (uint256 k; k < 4; ++k) {
                _signal(rs[i], 9500);
                _skip(1);
            }
        }
        for (uint256 i; i < 8; ++i) {
            _price(0.999e8);
            _skip(1);
        }
        IReactive.LogRecord memory l;
        l.chainId = ORIGIN;
        l.contractAddress = address(feed);
        l.topic0 = PRICE_TOPIC;
        l.topic1 = 0.97e8;
        l.data = abi.encode(block.timestamp);
        vm.prank(SYSTEM);
        uint256 g = gasleft();
        reactive.react(l);
        uint256 used = g - gasleft();
        emit log_named_uint("worst-case price react gas", used);
        assertLt(used, 900_000);
    }
}
