// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {AbstractReactive} from "@reactive/src/base/AbstractReactive.sol";
import {IReactive} from "@reactive/src/interfaces/IReactive.sol";
import {ISystemContract} from "@reactive/src/interfaces/ISystemContract.sol";

/// @title ReflexReactive
/// @notice The policy brain of PegReflex, running on Reactive Omni (Lasna).
/// @dev Subscribes to `RiskSignal` events from the RiskOracle on the origin
///      chain. Raw model scores are noisy, so this contract turns them into a
///      decision:
///        - tracks the latest reading per (asset, reporter/model)
///        - requires a quorum of fresh, elevated readings to PROTECT
///        - uses hysteresis (enter > exit threshold) so it does not flap
///        - enforces a cooldown between transitions, measured in origin
///          timestamps (Base Sepolia makes 200ms blocks, so no block counts)
///      On each transition it fans out callbacks to every registered vault,
///      on any number of destination chains, within one reactive transaction.
contract ReflexReactive is AbstractReactive {
    // keccak256("RiskSignal(address,address,bytes32,uint256,uint256,uint256)")
    uint256 public constant RISK_SIGNAL_TOPIC =
        uint256(keccak256("RiskSignal(address,address,bytes32,uint256,uint256,uint256)"));
    uint64 public constant CALLBACK_GAS_LIMIT = 1_000_000;
    uint256 public constant MAX_REPORTERS = 8;
    uint256 public constant MAX_DESTINATIONS = 4;

    enum RiskState {
        NORMAL,
        PROTECTED
    }

    struct Policy {
        uint16 enterBps; // score at/above which a reading counts as elevated
        uint16 exitBps; // score at/below which a reading counts as calm
        uint8 quorum; // distinct fresh readings required to transition
        uint32 window; // seconds a reading stays fresh
        uint32 cooldown; // minimum seconds between transitions
    }

    struct Destination {
        uint256 chainId;
        address vault;
    }

    struct Reading {
        uint16 scoreBps;
        uint64 observedAt;
        bytes32 modelId;
    }

    struct AssetState {
        RiskState state;
        uint64 lastTransition;
        uint32 transitions;
        address[] reporters;
    }

    event SignalObserved(
        address indexed asset,
        address indexed reporter,
        uint256 scoreBps,
        uint256 observedAt,
        uint8 elevated,
        uint8 calm
    );
    event RiskStateChanged(
        address indexed asset,
        RiskState indexed from,
        RiskState indexed to,
        uint256 scoreBps,
        bytes32 modelId,
        uint256 observedAt,
        uint256 callbacks
    );
    event DestinationAdded(uint256 indexed chainId, address indexed vault);
    event DestinationRemoved(uint256 indexed chainId, address indexed vault);
    event PolicyUpdated(uint16 enterBps, uint16 exitBps, uint8 quorum, uint32 window, uint32 cooldown);

    error NotOwner();
    error BadPolicy();
    error TooManyDestinations();
    error UnknownDestination();

    address public owner;
    uint256 public immutable originChainId;
    address public immutable oracle;
    Policy public policy;
    Destination[] internal _destinations;
    mapping(address => AssetState) internal _assets;
    /// asset => reporter => latest reading
    mapping(address => mapping(address => Reading)) public readings;

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(
        uint256 originChainId_,
        address oracle_,
        uint16 enterBps_,
        uint16 exitBps_,
        uint8 quorum_,
        uint32 window_,
        uint32 cooldown_
    ) payable {
        owner = msg.sender;
        originChainId = originChainId_;
        oracle = oracle_;
        _setPolicy(Policy(enterBps_, exitBps_, quorum_, window_, cooldown_));

        SYSTEM.subscribe(originChainId_, oracle_, RISK_SIGNAL_TOPIC, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
    }

    // ---------------------------------------------------------------------
    // Reactive entry point
    // ---------------------------------------------------------------------

    function react(IReactive.LogRecord calldata log) external onlySystem {
        if (log.chainId != originChainId || log.contractAddress != oracle || log.topic0 != RISK_SIGNAL_TOPIC) {
            return;
        }

        address asset = address(uint160(log.topic1));
        address reporter = address(uint160(log.topic2));
        bytes32 modelId = bytes32(log.topic3);
        (uint256 scoreBps,, uint256 observedAt) = abi.decode(log.data, (uint256, uint256, uint256));

        if (!_record(asset, reporter, scoreBps, observedAt, modelId)) return;

        (uint8 elevated, uint8 calm) = _tally(asset, observedAt);
        emit SignalObserved(asset, reporter, scoreBps, observedAt, elevated, calm);

        AssetState storage s = _assets[asset];
        Policy memory p = policy;
        bool cooled = s.transitions == 0 || observedAt >= uint256(s.lastTransition) + p.cooldown;
        if (!cooled) return;

        if (s.state == RiskState.NORMAL && elevated >= p.quorum) {
            _transition(asset, RiskState.PROTECTED, scoreBps, modelId, observedAt);
        } else if (s.state == RiskState.PROTECTED && calm >= p.quorum && elevated == 0) {
            _transition(asset, RiskState.NORMAL, scoreBps, modelId, observedAt);
        }
    }

    // ---------------------------------------------------------------------
    // Internals
    // ---------------------------------------------------------------------

    /// @return accepted false when the reading is stale/out of order or the
    ///         reporter set for this asset is full.
    function _record(address asset, address reporter, uint256 scoreBps, uint256 observedAt, bytes32 modelId)
        internal
        returns (bool accepted)
    {
        Reading storage r = readings[asset][reporter];
        if (r.observedAt == 0) {
            AssetState storage s = _assets[asset];
            if (s.reporters.length >= MAX_REPORTERS) return false;
            s.reporters.push(reporter);
        } else if (observedAt < r.observedAt) {
            return false; // out-of-order delivery: keep the newer reading
        }
        r.scoreBps = uint16(scoreBps > 10_000 ? 10_000 : scoreBps);
        r.observedAt = uint64(observedAt);
        r.modelId = modelId;
        return true;
    }

    function _tally(address asset, uint256 nowTs) internal view returns (uint8 elevated, uint8 calm) {
        Policy memory p = policy;
        address[] storage reps = _assets[asset].reporters;
        for (uint256 i; i < reps.length; ++i) {
            Reading storage r = readings[asset][reps[i]];
            if (nowTs > uint256(r.observedAt) + p.window) continue; // stale
            if (r.scoreBps >= p.enterBps) ++elevated;
            else if (r.scoreBps <= p.exitBps) ++calm;
        }
    }

    function _transition(address asset, RiskState to, uint256 scoreBps, bytes32 modelId, uint256 observedAt)
        internal
    {
        AssetState storage s = _assets[asset];
        RiskState from = s.state;
        s.state = to;
        s.lastTransition = uint64(observedAt);
        unchecked {
            ++s.transitions;
        }

        bytes memory payload = abi.encodeWithSignature(
            "onRiskState(address,address,uint8,uint16,bytes32,uint64)",
            address(0), // overwritten with this contract's address by the callback proxy
            asset,
            uint8(to),
            uint16(scoreBps),
            modelId,
            uint64(observedAt)
        );

        uint256 n = _destinations.length;
        for (uint256 i; i < n; ++i) {
            SYSTEM.requestCallbackV_1_0(
                ISystemContract.CallbackConfiguration_V_1_0({
                    chainId: _destinations[i].chainId,
                    recipient: _destinations[i].vault,
                    gasLimit: CALLBACK_GAS_LIMIT,
                    payload: payload
                })
            );
        }

        emit RiskStateChanged(asset, from, to, scoreBps, modelId, observedAt, n);
    }

    function _setPolicy(Policy memory p) internal {
        if (p.enterBps > 10_000 || p.exitBps >= p.enterBps || p.quorum == 0 || p.quorum > MAX_REPORTERS || p.window == 0) {
            revert BadPolicy();
        }
        policy = p;
        emit PolicyUpdated(p.enterBps, p.exitBps, p.quorum, p.window, p.cooldown);
    }

    // ---------------------------------------------------------------------
    // Admin
    // ---------------------------------------------------------------------

    function addDestination(uint256 chainId, address vault) external onlyOwner {
        if (_destinations.length >= MAX_DESTINATIONS) revert TooManyDestinations();
        _destinations.push(Destination(chainId, vault));
        emit DestinationAdded(chainId, vault);
    }

    function removeDestination(uint256 chainId, address vault) external onlyOwner {
        uint256 n = _destinations.length;
        for (uint256 i; i < n; ++i) {
            if (_destinations[i].chainId == chainId && _destinations[i].vault == vault) {
                _destinations[i] = _destinations[n - 1];
                _destinations.pop();
                emit DestinationRemoved(chainId, vault);
                return;
            }
        }
        revert UnknownDestination();
    }

    function setPolicy(uint16 enterBps, uint16 exitBps, uint8 quorum, uint32 window, uint32 cooldown)
        external
        onlyOwner
    {
        _setPolicy(Policy(enterBps, exitBps, quorum, window, cooldown));
    }

    function transferOwnership(address newOwner) external onlyOwner {
        owner = newOwner;
    }

    // ---------------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------------

    function destinations() external view returns (Destination[] memory) {
        return _destinations;
    }

    function assetState(address asset)
        external
        view
        returns (RiskState state, uint64 lastTransition, uint32 transitions, address[] memory reporters)
    {
        AssetState storage s = _assets[asset];
        return (s.state, s.lastTransition, s.transitions, s.reporters);
    }
}
