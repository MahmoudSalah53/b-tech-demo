"use client";

/**
 * Agent Client Component
 * Main entry point for the voice agent popup/iframe
 *
 * This component has been refactored to use modular hooks from:
 * @see ./agent-logic/hooks/
 */

import { useEffect, useMemo, useState } from "react";
import { Room, setLogLevel } from "livekit-client";

if (typeof window !== "undefined") {
  setLogLevel("error");
}
import {
  RoomAudioRenderer,
  RoomContext,
  StartAudio,
} from "@livekit/components-react";
import { Trigger } from "@/components/embed-popup/trigger";
import useConnectionDetails from "@/hooks/use-connection-details";
import { type AppConfig, EmbedErrorDetails } from "@/lib/types";
import "@/utils/siteAutomation";
import "@/utils/interactiveDomSerializer";
import { useRpcMethod } from "@/hooks/use-rpc-method";
import { rpcHandlers } from "@/components/embed-popup/rpc-handlers";

declare global {
  interface Window {
    __popupOpen?: boolean;
  }
}

// Import modular hooks
import {
  useCookieState,
  useTabSync,
  useRoomEvents,
  useRoomConnection,
  usePopupModeEvents,
  useIframeModeEvents,
  useDOMChangeDetection,
  useAgentDetection,
  usePopupToggle,
} from "@/components/embed-popup/agent-logic/hooks";

export type EmbedFixedAgentClientProps = {
  appConfig: AppConfig;
};

function AgentClient({ appConfig }: EmbedFixedAgentClientProps) {
  const room = useMemo(() => new Room(), []);
  const [error, setError] = useState<EmbedErrorDetails | null>(null);

  // Cookie-based state management
  const { popupOpen, setPopupOpen } = useCookieState();

  // Expose popup state globally so iframe wrapper/resize logic can know if the agent is open
  useEffect(() => {
    if (typeof window !== "undefined") {
      window.__popupOpen = popupOpen;
    }
  }, [popupOpen]);

  // Popup toggle logic
  const {
    isManualCloseRef,
    handleTogglePopup,
  } = usePopupToggle({ setPopupOpen, setError });

  // Connection details hook
  const {
    connectionDetails,
    error: connectionError,
    existingOrRefreshConnectionDetails,
  } = useConnectionDetails(appConfig);

  // Handle connection error
  useEffect(() => {
    if (connectionError) {
      setError({
        title: "Failed to connect to server",
        description: connectionError.message,
      });
    }
  }, [connectionError]);

  // Tab synchronization (heartbeat + takeover)
  const { tabId } = useTabSync({
    popupOpen,
    room,
    onTakeover: () => {
      isManualCloseRef.current = false;
      setPopupOpen(false);
    },
  });

  // Room events (disconnect, media errors)
  useRoomEvents({
    room,
    popupOpen,
    isManualCloseRef,
    setError,
  });

  // Room connection management
  useRoomConnection({
    room,
    popupOpen,
    appConfig,
    connectionDetails,
    existingOrRefreshConnectionDetails,
    isManualCloseRef,
    tabId,
    setError,
  });

  // Popup mode event listeners
  usePopupModeEvents({
    popupOpen,
    isManualCloseRef,
  });

  // Iframe mode event listeners
  useIframeModeEvents({
    popupOpen,
    room,
    connectionDetails,
    isManualCloseRef,
    setPopupOpen,
  });

  // DOM change detection
  useDOMChangeDetection({
    room,
    popupOpen,
  });

  // Agent detection and initial DOM RPC
  useAgentDetection({
    room,
    popupOpen,
    setError,
  });

  // Register all B.TECH Voice Assistant LiveKit RPC methods (registered before room.connect())
  useRpcMethod({
    room,
    popupOpen,
    methodName: "navigate",
    handler: rpcHandlers.navigate,
  });

  useRpcMethod({
    room,
    popupOpen,
    methodName: "close_panel",
    handler: rpcHandlers.close_panel,
  });

  useRpcMethod({
    room,
    popupOpen,
    methodName: "add_to_cart",
    handler: rpcHandlers.add_to_cart,
  });

  useRpcMethod({
    room,
    popupOpen,
    methodName: "update_cart_quantity",
    handler: rpcHandlers.update_cart_quantity,
  });

  useRpcMethod({
    room,
    popupOpen,
    methodName: "remove_from_cart",
    handler: rpcHandlers.remove_from_cart,
  });

  useRpcMethod({
    room,
    popupOpen,
    methodName: "get_cart",
    handler: rpcHandlers.get_cart,
  });

  useRpcMethod({
    room,
    popupOpen,
    methodName: "get_locations",
    handler: rpcHandlers.get_locations,
  });

  useRpcMethod({
    room,
    popupOpen,
    methodName: "set_location",
    handler: rpcHandlers.set_location,
  });

  useRpcMethod({
    room,
    popupOpen,
    methodName: "show_products",
    handler: rpcHandlers.show_products,
  });

  useRpcMethod({
    room,
    popupOpen,
    methodName: "add_to_favourites",
    handler: rpcHandlers.add_to_favourites,
  });

  useRpcMethod({
    room,
    popupOpen,
    methodName: "remove_from_favourites",
    handler: rpcHandlers.remove_from_favourites,
  });

  useRpcMethod({
    room,
    popupOpen,
    methodName: "get_prices",
    handler: rpcHandlers.get_prices,
  });

  useRpcMethod({
    room,
    popupOpen,
    methodName: "checkout",
    handler: rpcHandlers.checkout,
  });

  // Generic DOM automation fallbacks
  useRpcMethod({
    room,
    popupOpen,
    methodName: "click_button",
    handler: rpcHandlers.click_button,
  });

  useRpcMethod({
    room,
    popupOpen,
    methodName: "fill_input",
    handler: rpcHandlers.fill_input,
  });

  useRpcMethod({
    room,
    popupOpen,
    methodName: "set_radio",
    handler: rpcHandlers.set_radio,
  });

  useRpcMethod({
    room,
    popupOpen,
    methodName: "set_checkbox",
    handler: rpcHandlers.set_checkbox,
  });

  useRpcMethod({
    room,
    popupOpen,
    methodName: "select_option",
    handler: rpcHandlers.select_option,
  });

  return (
    <RoomContext.Provider value={room}>
      <RoomAudioRenderer />
      <StartAudio label="Start Audio" />

      <Trigger
        error={error}
        popupOpen={popupOpen}
        onToggle={handleTogglePopup}
      />
    </RoomContext.Provider>
  );
}

export default AgentClient;
