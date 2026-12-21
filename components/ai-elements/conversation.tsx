"use client";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { LhViewMessage, LhViewPart } from "@/src/core";
import { ArrowDownIcon, DownloadIcon } from "lucide-react";
import type { ComponentProps } from "react";
import { useCallback, useEffect, useMemo, useRef } from "react";
import {
  StickToBottom,
  useStickToBottom,
  useStickToBottomContext,
} from "use-stick-to-bottom";

export type ConversationProps = ComponentProps<typeof StickToBottom> & {
  /** When false, streaming text and tool/question completion resizes never
   *  auto-scroll the transcript; scrolling to bottom happens only on initial
   *  mount and explicit `scrollToBottom()` calls (learner submit or `↓` click). */
  stickOnResize?: boolean;
};

type ControlledState = {
  isAtBottom: boolean;
  __lhManualStick?: boolean;
};

const ManualStickConversation = ({
  className,
  initial = "smooth",
  resize = "smooth",
  mass,
  damping,
  stiffness,
  targetScrollTop,
  ...props
}: Omit<ConversationProps, "stickOnResize" | "instance">) => {
  const raw = useStickToBottom({
    initial,
    resize,
    mass,
    damping,
    stiffness,
    targetScrollTop,
  });
  const initialSettledRef = useRef(initial === false);
  const explicitScrollCountRef = useRef(0);

  const state = raw.state as unknown as ControlledState;
  if (!state.__lhManualStick) {
    let internalAtBottom = state.isAtBottom;
    Object.defineProperty(state, "__lhManualStick", {
      value: true,
      enumerable: false,
    });
    Object.defineProperty(state, "isAtBottom", {
      configurable: true,
      enumerable: true,
      get() {
        return !initialSettledRef.current || explicitScrollCountRef.current > 0
          ? internalAtBottom
          : false;
      },
      set(next: boolean) {
        internalAtBottom = next;
      },
    });
  }

  const rawStopRef = useRef(raw.stopScroll);
  rawStopRef.current = raw.stopScroll;
  const rawScrollRef = useRef(raw.scrollToBottom);
  rawScrollRef.current = raw.scrollToBottom;

  useEffect(() => {
    if (initialSettledRef.current) return;
    const schedule =
      typeof window !== "undefined" &&
      typeof window.requestAnimationFrame === "function"
        ? window.requestAnimationFrame.bind(window)
        : (cb: FrameRequestCallback) =>
            setTimeout(() => cb(Date.now()), 16) as unknown as number;
    let raf2: number | undefined;
    const raf1 = schedule(() => {
      raf2 = schedule(() => {
        initialSettledRef.current = true;
        if (explicitScrollCountRef.current === 0) {
          rawStopRef.current();
        }
      });
    });
    return () => {
      if (
        typeof window !== "undefined" &&
        typeof window.cancelAnimationFrame === "function"
      ) {
        window.cancelAnimationFrame(raf1);
        if (raf2 !== undefined) window.cancelAnimationFrame(raf2);
      }
    };
  }, []);

  const scrollToBottom = useCallback<typeof raw.scrollToBottom>(
    (scrollOptions) => {
      explicitScrollCountRef.current += 1;
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        explicitScrollCountRef.current = Math.max(
          0,
          explicitScrollCountRef.current - 1
        );
        if (explicitScrollCountRef.current === 0) {
          rawStopRef.current();
        }
      };
      const safetyTimer = setTimeout(release, 1500);
      try {
        return Promise.resolve(rawScrollRef.current(scrollOptions)).finally(
          () => {
            clearTimeout(safetyTimer);
            release();
          }
        );
      } catch (err) {
        clearTimeout(safetyTimer);
        release();
        throw err;
      }
    },
    []
  );

  const instance = useMemo(
    () => ({
      ...raw,
      scrollToBottom,
      isAtBottom: raw.isNearBottom,
    }),
    [raw, scrollToBottom]
  );

  return (
    <StickToBottom
      className={cn("relative flex-1 overflow-y-hidden", className)}
      initial={initial}
      instance={instance}
      resize={resize}
      role="log"
      {...props}
    />
  );
};

export const Conversation = ({
  className,
  stickOnResize = true,
  ...props
}: ConversationProps) =>
  stickOnResize ? (
    <StickToBottom
      className={cn("relative flex-1 overflow-y-hidden", className)}
      initial="smooth"
      resize="smooth"
      role="log"
      {...props}
    />
  ) : (
    <ManualStickConversation className={className} {...props} />
  );

export type ConversationContentProps = ComponentProps<
  typeof StickToBottom.Content
>;

export const ConversationContent = ({
  className,
  ...props
}: ConversationContentProps) => (
  <StickToBottom.Content
    className={cn("flex flex-col gap-8 p-4", className)}
    {...props}
  />
);

export type ConversationEmptyStateProps = ComponentProps<"div"> & {
  title?: string;
  description?: string;
  icon?: React.ReactNode;
};

export const ConversationEmptyState = ({
  className,
  title = "No messages yet",
  description = "Start a conversation to see messages here",
  icon,
  children,
  ...props
}: ConversationEmptyStateProps) => (
  <div
    className={cn(
      "flex size-full flex-col items-center justify-center gap-3 p-8 text-center",
      className
    )}
    {...props}
  >
    {children ?? (
      <>
        {icon && <div className="text-muted-foreground">{icon}</div>}
        <div className="space-y-1">
          <h3 className="font-medium text-sm">{title}</h3>
          {description && (
            <p className="text-muted-foreground text-sm">{description}</p>
          )}
        </div>
      </>
    )}
  </div>
);

export type ConversationScrollButtonProps = ComponentProps<typeof Button>;

export const ConversationScrollButton = ({
  className,
  ...props
}: ConversationScrollButtonProps) => {
  const { isAtBottom, scrollToBottom } = useStickToBottomContext();

  const handleScrollToBottom = useCallback(() => {
    scrollToBottom();
  }, [scrollToBottom]);

  return (
    !isAtBottom && (
      <Button
        className={cn(
          "absolute bottom-4 left-[50%] translate-x-[-50%] rounded-full dark:bg-background dark:hover:bg-muted",
          className
        )}
        onClick={handleScrollToBottom}
        size="icon"
        type="button"
        variant="outline"
        aria-label="Scroll to bottom"
        {...props}
      >
        <ArrowDownIcon className="size-4" />
      </Button>
    )
  );
};

const getMessageText = (message: LhViewMessage): string =>
  message.parts
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("");

export type ConversationDownloadProps = Omit<
  ComponentProps<typeof Button>,
  "onClick"
> & {
  messages: LhViewMessage[];
  filename?: string;
  formatMessage?: (message: LhViewMessage, index: number) => string;
};

const defaultFormatMessage = (message: LhViewMessage): string => {
  const roleLabel =
    message.role.charAt(0).toUpperCase() + message.role.slice(1);
  return `**${roleLabel}:** ${getMessageText(message)}`;
};

export const messagesToMarkdown = (
  messages: LhViewMessage[],
  formatMessage: (
    message: LhViewMessage,
    index: number
  ) => string = defaultFormatMessage
): string => messages.map((msg, i) => formatMessage(msg, i)).join("\n\n");

export const ConversationDownload = ({
  messages,
  filename = "conversation.md",
  formatMessage = defaultFormatMessage,
  className,
  children,
  ...props
}: ConversationDownloadProps) => {
  const handleDownload = useCallback(() => {
    const markdown = messagesToMarkdown(messages, formatMessage);
    const blob = new Blob([markdown], { type: "text/markdown" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }, [messages, filename, formatMessage]);

  return (
    <Button
      className={cn(
        "absolute top-4 right-4 rounded-full dark:bg-background dark:hover:bg-muted",
        className
      )}
      onClick={handleDownload}
      size="icon"
      type="button"
      variant="outline"
      {...props}
    >
      {children ?? <DownloadIcon className="size-4" />}
    </Button>
  );
};
