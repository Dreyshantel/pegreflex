// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {AbstractCallback} from "@reactive/src/base/AbstractCallback.sol";
import {IPayable} from "@reactive/src/interfaces/IPayable.sol";

/// @title AssessmentDesk
/// @notice Where the Reactive contract asks the AI for an urgent assessment.
/// @dev Callback contract on the origin chain (Base Sepolia). When
///      ReflexReactive sees the price move sharply, it calls `onAssessmentRequest`
///      through the callback proxy; the desk emits `AssessmentRequested`, which
///      the agents listen for and answer at once. This closes the loop in the
///      other direction: Reactive triggers the AI, not only the AI triggering Reactive.
contract AssessmentDesk is AbstractCallback {
    event AssessmentRequested(
        uint256 indexed requestId, address indexed asset, uint256 priceE8, uint16 moveBps, uint64 observedAt, uint256 latency
    );

    uint256 public requests;

    constructor(address callbackProxy_, address reactive_)
        payable
        AbstractCallback(IPayable(payable(callbackProxy_)), reactive_)
    {}

    /// @param sender Overwritten by the callback proxy with the Reactive contract's address.
    function onAssessmentRequest(address sender, address asset, uint256 priceE8, uint16 moveBps, uint64 observedAt)
        external
        onlyServiceProvider
        onlyCallbackSender(sender)
    {
        unchecked {
            ++requests;
        }
        uint256 latency = block.timestamp > observedAt ? block.timestamp - observedAt : 0;
        emit AssessmentRequested(requests, asset, priceE8, moveBps, observedAt, latency);
    }

    function coverDebt() external {
        _coverDebt();
    }
}
