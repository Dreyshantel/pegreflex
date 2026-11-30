// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {AbstractReactive} from "@reactive/src/base/AbstractReactive.sol";
import {IReactive} from "@reactive/src/interfaces/IReactive.sol";
import {ISystemContract} from "@reactive/src/interfaces/ISystemContract.sol";

/// @title ReflexReactive
/// @notice The decision-maker of PegReflex, running on Reactive Omni (Lasna).
///
/// It works with AI models in three ways:
///   1. AI decides:   model scores (RiskSignal) drive the protect / release decision.
///   2. AI triggered: when the on-chain price moves sharply, this contract asks
///                    the models for an urgent assessment via a callback.
///   3. AI graded:    every alarm and every all-clear is a prediction. This contract
///                    checks it against the price that actually followed, and keeps
///                    an on-chain reputation per model. Votes are weighted by that
///                    reputation, so a model that cries wolf loses its say.
///
/// Origin events (Base Sepolia):
///   - RiskOracle.RiskSignal         model scores
///   - PriceFeed.AnswerUpdated       Chainlink-style price updates
/// Callbacks:
///   - ReflexVault.onRiskState       on every registered destination chain
///   - AssessmentDesk.onAssessmentRequest   back to the origin chain
///
/// All timers use origin timestamps (Base Sepolia makes 200 ms blocks).
contract ReflexReactive is AbstractReactive {
    // ------------------------------------------------------------------ constants

    uint256 public constant RISK_SIGNAL_TOPIC =
        uint256(keccak256("RiskSignal(address,address,bytes32,uint256,uint256,uint256)"));
    uint256 public constant ANSWER_UPDATED_TOPIC = uint256(keccak256("AnswerUpdated(int256,uint256,uint256)"));
    uint64 public constant CALLBACK_GAS_LIMIT = 1_000_000;
    uint256 public constant MAX_REPORTERS = 4;
    uint256 public constant MAX_OPEN = 4;
    uint256 public constant MAX_DESTINATIONS = 4;
    uint256 public constant PRICE_RING = 8;
    uint256 internal constant PEG_E8 = 1e8;
    uint256 internal constant BPS = 10_000;

    // ---------------------------------------------------------------------- types

    enum RiskState {
        NORMAL,
        PROTECTED
    }

    enum Grade {
        HIT, // alarm, and the peg broke
        FALSE_ALARM, // alarm, and the peg held
        MISS, // all-clear, and the peg broke
        CORRECT_CALM // all-clear, and the peg held
    }

    struct Policy {
        uint16 enterBps; // a score at/above this is an alarm
        uint16 exitBps; // a score at/below this is an all-clear
        uint32 quorumWeight; // summed reputation needed to act
        uint16 minRep; // below this a model's vote counts for nothing
        uint32 window; // seconds a reading stays fresh
        uint32 cooldown; // minimum seconds between transitions
    }

    struct Grading {
        uint32 horizon; // seconds a prediction stays open
        uint64 breakE8; // the peg counts as broken below this price
        uint16 alphaBps; // how fast reputation moves on each graded call
        uint16 defaultRep; // reputation of a new model
    }

    struct Trigger {
        uint16 moveBps; // price move within `window` that triggers an assessment
        uint16 devBps; // deviation from peg that triggers an assessment
        uint32 window;
        uint32 cooldown;
    }

    struct Destination {
        uint256 chainId;
        address target;
    }

    struct Reading {
        uint16 scoreBps;
        uint64 observedAt;
        bytes32 modelId;
    }

    struct Prediction {
        uint16 scoreBps;
        uint64 openedAt;
        uint64 deadline;
        bool alarm;
        bool active;
    }

    struct Reputation {
        uint16 rep;
        uint32 hits;
        uint32 falseAlarms;
        uint32 misses;
        uint32 correctCalms;
    }

    struct PricePoint {
        uint128 priceE8;
        uint64 ts;
    }

    // --------------------------------------------------------------------- events

    event PriceObserved(uint256 priceE8, uint256 observedAt, uint256 moveBps, uint256 devBps);
    event AssessmentTriggered(uint256 priceE8, uint256 moveBps, uint256 devBps, uint256 observedAt);
    event SignalObserved(
        address indexed reporter, uint256 scoreBps, uint256 rep, uint256 elevatedWeight, uint256 calmWeight, uint256 observedAt
    );
    event AlarmDiscounted(address indexed reporter, uint256 scoreBps, uint256 rep, uint256 minRep);
    event ModelGraded(address indexed reporter, Grade indexed grade, uint256 scoreBps, uint256 openedAt, uint256 rep);
    event RiskStateChanged(
        RiskState indexed from,
        RiskState indexed to,
        uint256 scoreBps,
        bytes32 modelId,
        uint256 observedAt,
        uint256 elevatedWeight,
        uint256 callbacks
    );
    event DestinationAdded(uint256 indexed chainId, address indexed vault);
    event DestinationRemoved(uint256 indexed chainId, address indexed vault);
    event AssessmentDeskSet(uint256 indexed chainId, address indexed desk);
    event PolicyUpdated(Policy policy);
    event GradingUpdated(Grading grading);
    event TriggerUpdated(Trigger trigger);

    error NotOwner();
    error BadConfig();
    error TooManyDestinations();
    error UnknownDestination();

    // -------------------------------------------------------------------- storage

    address public owner;
    uint256 public immutable originChainId;
    address public immutable oracle;
    address public immutable feed;
    address public immutable asset;

    Policy public policy;
    Grading public grading;
    Trigger public trigger;
    Destination[] internal _destinations;
    Destination public assessmentDesk;

    RiskState public state;
    uint64 public lastTransition;
    uint32 public transitions;

    address[] internal _reporters;
    mapping(address => bool) public isKnownReporter;
    mapping(address => Reading) public readings;
    mapping(address => Reputation) public reputation;
    mapping(address => Prediction[MAX_OPEN]) internal _open;

    PricePoint[PRICE_RING] internal _prices;
    uint256 internal _priceHead;
    uint128 public lastPriceE8;
    uint64 public lastPriceAt;
    uint64 public lastTriggerAt;
    uint32 public assessments;

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(uint256 originChainId_, address oracle_, address feed_, address asset_) payable {
        owner = msg.sender;
        originChainId = originChainId_;
        oracle = oracle_;
        feed = feed_;
        asset = asset_;

        _setPolicy(Policy({enterBps: 8000, exitBps: 3000, quorumWeight: 6000, minRep: 5000, window: 120, cooldown: 30}));
        _setGrading(Grading({horizon: 20, breakE8: 98_500_000, alphaBps: 3000, defaultRep: 7000}));
        _setTrigger(Trigger({moveBps: 30, devBps: 100, window: 10, cooldown: 10}));

        SYSTEM.subscribe(originChainId_, oracle_, RISK_SIGNAL_TOPIC, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        SYSTEM.subscribe(originChainId_, feed_, ANSWER_UPDATED_TOPIC, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
    }

    // ------------------------------------------------------------ reactive entry

    function react(IReactive.LogRecord calldata log) external onlySystem {
        if (log.chainId != originChainId) return;
        if (log.contractAddress == feed && log.topic0 == ANSWER_UPDATED_TOPIC) {
            _onPrice(log);
        } else if (log.contractAddress == oracle && log.topic0 == RISK_SIGNAL_TOPIC) {
            _onSignal(log);
        }
    }

    // -------------------------------------------------------------- price events

    function _onPrice(IReactive.LogRecord calldata log) internal {
        int256 answer = int256(log.topic1);
        if (answer <= 0) return;
        uint256 p = uint256(answer);
        uint256 ts = abi.decode(log.data, (uint256));
        if (ts < lastPriceAt) return; // out-of-order delivery

        _gradeOpenPredictions(p, ts);

        (uint256 moveBps, uint256 devBps) = _moves(p, ts);
        emit PriceObserved(p, ts, moveBps, devBps);
        _maybeTrigger(p, ts, moveBps, devBps);

        _prices[_priceHead] = PricePoint(uint128(p), uint64(ts));
        _priceHead = (_priceHead + 1) % PRICE_RING;
        lastPriceE8 = uint128(p);
        lastPriceAt = uint64(ts);
    }

    /// @dev Largest move against any recent price, and deviation from peg, in bps.
    function _moves(uint256 p, uint256 ts) internal view returns (uint256 moveBps, uint256 devBps) {
        uint256 w = trigger.window;
        uint256 maxDiff;
        for (uint256 i; i < PRICE_RING; ++i) {
            PricePoint storage pt = _prices[i];
            if (pt.ts == 0 || uint256(pt.ts) + w < ts) continue;
            uint256 q = pt.priceE8;
            uint256 d = p > q ? p - q : q - p;
            if (d > maxDiff) maxDiff = d;
        }
        moveBps = (maxDiff * BPS) / PEG_E8;
        devBps = ((p > PEG_E8 ? p - PEG_E8 : PEG_E8 - p) * BPS) / PEG_E8;
    }

    function _maybeTrigger(uint256 p, uint256 ts, uint256 moveBps, uint256 devBps) internal {
        Trigger memory t = trigger;
        if (assessmentDesk.target == address(0)) return;
        if (moveBps < t.moveBps && devBps < t.devBps) return;
        if (lastTriggerAt != 0 && ts < uint256(lastTriggerAt) + t.cooldown) return;

        lastTriggerAt = uint64(ts);
        unchecked {
            ++assessments;
        }
        uint256 signal = moveBps > devBps ? moveBps : devBps;
        SYSTEM.requestCallbackV_1_0(
            ISystemContract.CallbackConfiguration_V_1_0({
                chainId: assessmentDesk.chainId,
                recipient: assessmentDesk.target,
                gasLimit: CALLBACK_GAS_LIMIT,
                payload: abi.encodeWithSignature(
                    "onAssessmentRequest(address,address,uint256,uint16,uint64)",
                    address(0),
                    asset,
                    p,
                    uint16(signal > type(uint16).max ? type(uint16).max : signal),
                    uint64(ts)
                )
            })
        );
        emit AssessmentTriggered(p, moveBps, devBps, ts);
    }

    // ------------------------------------------------------------------ grading

    function _gradeOpenPredictions(uint256 p, uint256 ts) internal {
        bool broken = p < grading.breakE8;
        uint256 n = _reporters.length;
        for (uint256 i; i < n; ++i) {
            address r = _reporters[i];
            Prediction[MAX_OPEN] storage ps = _open[r];
            for (uint256 k; k < MAX_OPEN; ++k) {
                Prediction storage pr = ps[k];
                if (!pr.active) continue;
                if (ts <= pr.openedAt) continue; // only prices that came after the call
                if (ts <= pr.deadline) {
                    if (broken) _settle(r, pr, true);
                } else {
                    _settle(r, pr, false);
                }
            }
        }
    }

    function _settle(address r, Prediction storage pr, bool broke) internal {
        pr.active = false;
        Reputation storage rp = reputation[r];
        uint256 rep = rp.rep;
        uint256 a = grading.alphaBps;
        Grade g;
        if (pr.alarm) {
            if (broke) {
                g = Grade.HIT;
                rep += ((BPS - rep) * a) / BPS;
                ++rp.hits;
            } else {
                g = Grade.FALSE_ALARM;
                rep -= (rep * a) / BPS;
                ++rp.falseAlarms;
            }
        } else {
            if (broke) {
                g = Grade.MISS;
                rep -= (rep * a) / BPS;
                ++rp.misses;
            } else {
                ++rp.correctCalms;
                return; // a correct all-clear is expected; it neither earns nor costs trust
            }
        }
        rp.rep = uint16(rep);
        emit ModelGraded(r, g, pr.scoreBps, pr.openedAt, rep);
    }

    // ------------------------------------------------------------- model signals

    function _onSignal(IReactive.LogRecord calldata log) internal {
        if (address(uint160(log.topic1)) != asset) return;
        address r = address(uint160(log.topic2));
        bytes32 modelId = bytes32(log.topic3);
        (uint256 score,, uint256 observedAt) = abi.decode(log.data, (uint256, uint256, uint256));
        if (score > BPS) score = BPS;

        if (!isKnownReporter[r]) {
            if (_reporters.length >= MAX_REPORTERS) return;
            isKnownReporter[r] = true;
            _reporters.push(r);
            reputation[r].rep = grading.defaultRep;
        }
        Reading storage rd = readings[r];
        if (rd.observedAt != 0 && observedAt < rd.observedAt) return; // out-of-order
        rd.scoreBps = uint16(score);
        rd.observedAt = uint64(observedAt);
        rd.modelId = modelId;

        Policy memory pol = policy;
        _openPrediction(r, score, observedAt, pol);

        (uint256 elevatedW, uint256 calmW, bool noTrustedVoice, bool allCalm) = _tally(observedAt, pol);
        uint256 rep = reputation[r].rep;
        emit SignalObserved(r, score, rep, elevatedW, calmW, observedAt);
        if (score >= pol.enterBps && rep < pol.minRep) emit AlarmDiscounted(r, score, rep, pol.minRep);

        bool cooled = transitions == 0 || observedAt >= uint256(lastTransition) + pol.cooldown;
        if (!cooled) return;
        if (state == RiskState.NORMAL && elevatedW >= pol.quorumWeight) {
            _transition(RiskState.PROTECTED, score, modelId, observedAt, elevatedW);
        } else if (state == RiskState.PROTECTED && elevatedW == 0) {
            // Release on a trusted all-clear. Fail-safe: if no trusted model has a
            // fresh reading, release only when every fresh reading is calm, so a set
            // of discredited models can never trigger protection, nor hold it forever.
            if (calmW >= pol.quorumWeight || (noTrustedVoice && allCalm)) {
                _transition(RiskState.NORMAL, score, modelId, observedAt, elevatedW);
            }
        }
    }

    /// @dev A new reading revises the model's earlier all-clears (they are closed
    ///      ungraded), but its alarms stay open until the market settles them.
    function _openPrediction(address r, uint256 score, uint256 observedAt, Policy memory pol) internal {
        Prediction[MAX_OPEN] storage ps = _open[r];
        for (uint256 k; k < MAX_OPEN; ++k) {
            if (ps[k].active && !ps[k].alarm) ps[k].active = false;
        }
        bool alarm = score >= pol.enterBps;
        if (!alarm && score > pol.exitBps) return; // mid-band: no call made
        // Once the peg is already broken, calling it broken is no forecast:
        // only calls made while the peg still held are graded.
        if (lastPriceE8 != 0 && lastPriceE8 < grading.breakE8) return;
        // Repeating an alarm that is still open is the same call: grade it once.
        if (alarm) {
            for (uint256 k; k < MAX_OPEN; ++k) {
                if (ps[k].active && ps[k].alarm) return;
            }
        }

        uint256 slot = MAX_OPEN;
        uint256 oldest = type(uint256).max;
        uint256 oldestSlot;
        for (uint256 k; k < MAX_OPEN; ++k) {
            if (!ps[k].active) {
                slot = k;
                break;
            }
            if (ps[k].openedAt < oldest) {
                oldest = ps[k].openedAt;
                oldestSlot = k;
            }
        }
        if (slot == MAX_OPEN) slot = oldestSlot;
        ps[slot] = Prediction({
            scoreBps: uint16(score),
            openedAt: uint64(observedAt),
            deadline: uint64(observedAt + grading.horizon),
            alarm: alarm,
            active: true
        });
    }

    function _tally(uint256 nowTs, Policy memory pol)
        internal
        view
        returns (uint256 elevatedW, uint256 calmW, bool noTrustedVoice, bool allCalm)
    {
        noTrustedVoice = true;
        allCalm = true;
        bool anyFresh;
        uint256 n = _reporters.length;
        for (uint256 i; i < n; ++i) {
            address r = _reporters[i];
            Reading storage rd = readings[r];
            if (nowTs > uint256(rd.observedAt) + pol.window) continue; // stale
            anyFresh = true;
            if (rd.scoreBps > pol.exitBps) allCalm = false;
            uint256 rep = reputation[r].rep;
            if (rep < pol.minRep) continue; // discounted: no vote
            noTrustedVoice = false;
            if (rd.scoreBps >= pol.enterBps) elevatedW += rep;
            else if (rd.scoreBps <= pol.exitBps) calmW += rep;
        }
        if (!anyFresh) allCalm = false;
    }

    function _transition(RiskState to, uint256 score, bytes32 modelId, uint256 observedAt, uint256 elevatedW) internal {
        RiskState from = state;
        state = to;
        lastTransition = uint64(observedAt);
        unchecked {
            ++transitions;
        }

        bytes memory payload = abi.encodeWithSignature(
            "onRiskState(address,address,uint8,uint16,bytes32,uint64)",
            address(0), // overwritten with this contract's address by the callback proxy
            asset,
            uint8(to),
            uint16(score),
            modelId,
            uint64(observedAt)
        );
        uint256 n = _destinations.length;
        for (uint256 i; i < n; ++i) {
            SYSTEM.requestCallbackV_1_0(
                ISystemContract.CallbackConfiguration_V_1_0({
                    chainId: _destinations[i].chainId,
                    recipient: _destinations[i].target,
                    gasLimit: CALLBACK_GAS_LIMIT,
                    payload: payload
                })
            );
        }
        emit RiskStateChanged(from, to, score, modelId, observedAt, elevatedW, n);
    }

    // -------------------------------------------------------------------- admin

    function addDestination(uint256 chainId, address vault) external onlyOwner {
        if (_destinations.length >= MAX_DESTINATIONS) revert TooManyDestinations();
        _destinations.push(Destination(chainId, vault));
        emit DestinationAdded(chainId, vault);
    }

    function removeDestination(uint256 chainId, address vault) external onlyOwner {
        uint256 n = _destinations.length;
        for (uint256 i; i < n; ++i) {
            if (_destinations[i].chainId == chainId && _destinations[i].target == vault) {
                _destinations[i] = _destinations[n - 1];
                _destinations.pop();
                emit DestinationRemoved(chainId, vault);
                return;
            }
        }
        revert UnknownDestination();
    }

    function setAssessmentDesk(uint256 chainId, address desk) external onlyOwner {
        assessmentDesk = Destination(chainId, desk);
        emit AssessmentDeskSet(chainId, desk);
    }

    function setPolicy(Policy calldata p) external onlyOwner {
        _setPolicy(p);
    }

    function setGrading(Grading calldata g) external onlyOwner {
        _setGrading(g);
    }

    function setTrigger(Trigger calldata t) external onlyOwner {
        _setTrigger(t);
    }

    function transferOwnership(address newOwner) external onlyOwner {
        owner = newOwner;
    }

    /// @notice Recover unused REACT (e.g. before retiring a deployment).
    function withdraw(uint256 amount) external onlyOwner {
        (bool ok,) = payable(owner).call{value: amount}("");
        require(ok, "withdraw failed");
    }

    function _setPolicy(Policy memory p) internal {
        if (p.enterBps > BPS || p.exitBps >= p.enterBps || p.quorumWeight == 0 || p.window == 0) revert BadConfig();
        policy = p;
        emit PolicyUpdated(p);
    }

    function _setGrading(Grading memory g) internal {
        if (g.horizon == 0 || g.alphaBps > BPS || g.defaultRep > BPS || g.breakE8 == 0) revert BadConfig();
        grading = g;
        emit GradingUpdated(g);
    }

    function _setTrigger(Trigger memory t) internal {
        if (t.window == 0) revert BadConfig();
        trigger = t;
        emit TriggerUpdated(t);
    }

    // -------------------------------------------------------------------- views

    function destinations() external view returns (Destination[] memory) {
        return _destinations;
    }

    function reporters() external view returns (address[] memory) {
        return _reporters;
    }

    function openPredictions(address reporter) external view returns (Prediction[MAX_OPEN] memory) {
        return _open[reporter];
    }
}
