// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {AbstractCallback} from "@reactive/src/base/AbstractCallback.sol";
import {IPayable} from "@reactive/src/interfaces/IPayable.sol";
import {IERC20Min, ISwapRouterMin} from "./interfaces/Minimal.sol";

/// @title ReflexVault
/// @notice A personal "guard" vault on a destination chain (Base Sepolia or
///         Unichain Sepolia). The owner parks an at-risk stablecoin here; when
///         the Reactive contract declares a depeg, the vault rotates the whole
///         balance into a safe asset in the same block the callback lands.
/// @dev Only the Reactive callback proxy may call `onRiskState`, and only on
///      behalf of the one ReflexReactive contract fixed at deploy time.
contract ReflexVault is AbstractCallback {
    enum Mode {
        ACTIVE,
        PROTECTED
    }

    event Deposited(address indexed from, uint256 amount);
    event Withdrawn(address indexed token, address indexed to, uint256 amount);
    /// @param latency Seconds between the model's observation on the origin
    ///                chain and the protective swap on this chain.
    event Protected(
        address indexed asset, uint256 amountIn, uint256 amountOut, uint16 scoreBps, bytes32 modelId, uint64 observedAt, uint256 latency
    );
    event Reentered(address indexed asset, uint256 amountIn, uint256 amountOut, uint16 scoreBps, uint64 observedAt);
    event ModeChanged(Mode from, Mode to, bool viaReactive);
    event SwapFailed(bytes reason);
    event SignalIgnored(address indexed asset, uint8 state);
    event AutoReenterSet(bool enabled);

    error NotOwner();
    error ZeroAmount();
    error TokenTransferFailed();

    address public owner;
    address public immutable watchedAsset;
    IERC20Min public immutable riskToken;
    IERC20Min public immutable safeToken;
    ISwapRouterMin public immutable router;
    bool public autoReenter;
    Mode public mode;

    uint32 public protections;
    uint64 public lastObservedAt;
    uint256 public lastLatency;

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(
        address callbackProxy_,
        address reactive_,
        address watchedAsset_,
        address riskToken_,
        address safeToken_,
        address router_,
        bool autoReenter_
    ) payable AbstractCallback(IPayable(payable(callbackProxy_)), reactive_) {
        owner = msg.sender;
        watchedAsset = watchedAsset_;
        riskToken = IERC20Min(riskToken_);
        safeToken = IERC20Min(safeToken_);
        router = ISwapRouterMin(router_);
        autoReenter = autoReenter_;
    }

    // ---------------------------------------------------------------------
    // Reactive callback
    // ---------------------------------------------------------------------

    /// @param sender  Overwritten by the callback proxy with the Reactive
    ///                contract's address; checked against `_CALLBACK_SENDER`.
    function onRiskState(
        address sender,
        address asset,
        uint8 state,
        uint16 scoreBps,
        bytes32 modelId,
        uint64 observedAt
    ) external onlyServiceProvider onlyCallbackSender(sender) {
        if (asset != watchedAsset || observedAt < lastObservedAt) {
            emit SignalIgnored(asset, state);
            return;
        }
        lastObservedAt = observedAt;

        if (state == uint8(Mode.PROTECTED) && mode == Mode.ACTIVE) {
            _protect(asset, scoreBps, modelId, observedAt, true);
        } else if (state == uint8(Mode.ACTIVE) && mode == Mode.PROTECTED) {
            _resume(asset, scoreBps, observedAt, true);
        } else {
            emit SignalIgnored(asset, state);
        }
    }

    // ---------------------------------------------------------------------
    // Owner actions
    // ---------------------------------------------------------------------

    function deposit(uint256 amount) external {
        if (amount == 0) revert ZeroAmount();
        if (!riskToken.transferFrom(msg.sender, address(this), amount)) revert TokenTransferFailed();
        emit Deposited(msg.sender, amount);
        // Depositing into a vault that is already protected parks funds in the safe asset too.
        if (mode == Mode.PROTECTED) _swapAll(riskToken, safeToken);
    }

    function withdraw(address token, uint256 amount, address to) external onlyOwner {
        if (!IERC20Min(token).transfer(to, amount)) revert TokenTransferFailed();
        emit Withdrawn(token, to, amount);
    }

    /// @notice Manual panic button, same path as the reactive callback.
    function protectNow() external onlyOwner {
        if (mode == Mode.ACTIVE) _protect(watchedAsset, 0, bytes32(0), uint64(block.timestamp), false);
    }

    function resumeNow() external onlyOwner {
        if (mode == Mode.PROTECTED) _resume(watchedAsset, 0, uint64(block.timestamp), false);
    }

    function setAutoReenter(bool enabled) external onlyOwner {
        autoReenter = enabled;
        emit AutoReenterSet(enabled);
    }

    function transferOwnership(address newOwner) external onlyOwner {
        owner = newOwner;
    }

    /// @notice Pays any outstanding callback debt to the proxy from this vault's ETH.
    function coverDebt() external {
        _coverDebt();
    }

    // ---------------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------------

    function balances() external view returns (uint256 risk, uint256 safe) {
        return (riskToken.balanceOf(address(this)), safeToken.balanceOf(address(this)));
    }

    // ---------------------------------------------------------------------
    // Internals
    // ---------------------------------------------------------------------

    function _protect(address asset, uint16 scoreBps, bytes32 modelId, uint64 observedAt, bool viaReactive) internal {
        (uint256 amountIn, uint256 amountOut) = _swapAll(riskToken, safeToken);
        _setMode(Mode.PROTECTED, viaReactive);
        unchecked {
            ++protections;
        }
        uint256 latency = block.timestamp > observedAt ? block.timestamp - observedAt : 0;
        lastLatency = latency;
        emit Protected(asset, amountIn, amountOut, scoreBps, modelId, observedAt, latency);
    }

    function _resume(address asset, uint16 scoreBps, uint64 observedAt, bool viaReactive) internal {
        uint256 amountIn;
        uint256 amountOut;
        if (autoReenter) (amountIn, amountOut) = _swapAll(safeToken, riskToken);
        _setMode(Mode.ACTIVE, viaReactive);
        emit Reentered(asset, amountIn, amountOut, scoreBps, observedAt);
    }

    function _setMode(Mode to, bool viaReactive) internal {
        emit ModeChanged(mode, to, viaReactive);
        mode = to;
    }

    /// @dev Never reverts: a failed swap must not make the callback revert,
    ///      or the mode change would be lost too.
    function _swapAll(IERC20Min tokenIn, IERC20Min tokenOut) internal returns (uint256 amountIn, uint256 amountOut) {
        amountIn = tokenIn.balanceOf(address(this));
        if (amountIn == 0) return (0, 0);
        tokenIn.approve(address(router), amountIn);
        try router.swap(address(tokenIn), address(tokenOut), amountIn, 0) returns (uint256 out) {
            amountOut = out;
        } catch (bytes memory reason) {
            tokenIn.approve(address(router), 0);
            emit SwapFailed(reason);
            return (0, 0);
        }
    }
}
