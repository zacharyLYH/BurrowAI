import { useRef, type HTMLAttributes } from "react";
import { useIsMobile } from "@/lib/use-mobile";
import { useNearViewport } from "@/lib/use-near-viewport";
import { cn } from "@/lib/utils";

const SAFARI_WIDTH = 1203;
const SAFARI_HEIGHT = 753;
const SCREEN_X = 1;
const SCREEN_Y = 52;
const SCREEN_WIDTH = 1200;
const SCREEN_HEIGHT = 700;

const LEFT_PCT = (SCREEN_X / SAFARI_WIDTH) * 100;
const TOP_PCT = (SCREEN_Y / SAFARI_HEIGHT) * 100;
const WIDTH_PCT = (SCREEN_WIDTH / SAFARI_WIDTH) * 100;
const HEIGHT_PCT = (SCREEN_HEIGHT / SAFARI_HEIGHT) * 100;

type SafariProps = HTMLAttributes<HTMLDivElement> & {
  url?: string;
  imageSrc?: string;
  videoSrc?: string;
  videoTestId?: string;
  videoLabel?: string;
  videoPoster?: string;
  videoPosterSmall?: string;
  videoControls?: boolean;
  captions?: string;
  captionsLabel?: string;
};

// Magic UI Safari chrome. The screen takes a still or an inline video; the
// frame itself is decoration, so its SVG stays out of the accessibility tree.
export function Safari({
  imageSrc,
  videoSrc,
  videoTestId,
  videoLabel,
  videoPoster,
  videoPosterSmall,
  videoControls = false,
  captions,
  captionsLabel = "English",
  url,
  className,
  style,
  ...props
}: SafariProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const isNear = useNearViewport(hostRef);
  const isMobile = useIsMobile();
  const poster = isMobile && videoPosterSmall ? videoPosterSmall : videoPoster;
  const hasVideo = Boolean(videoSrc);
  const hasMedia = hasVideo || Boolean(imageSrc);

  return (
    <div
      ref={hostRef}
      className={cn("relative inline-block w-full align-middle leading-none", className)}
      style={{ aspectRatio: `${SAFARI_WIDTH}/${SAFARI_HEIGHT}`, ...style }}
      {...props}
    >
      {hasVideo && (
        <div
          className="absolute z-0 overflow-hidden bg-black"
          style={{
            left: `${LEFT_PCT}%`,
            top: `${TOP_PCT}%`,
            width: `${WIDTH_PCT}%`,
            height: `${HEIGHT_PCT}%`,
          }}
        >
          {isNear && (
            <video
              data-testid={videoTestId}
              className="block size-full bg-black object-contain"
              controls={videoControls}
              autoPlay
              loop
              muted
              playsInline
              preload="metadata"
              poster={poster}
              aria-label={videoLabel}
            >
              <source src={videoSrc} type="video/webm" />
              {captions && (
                <track kind="captions" src={captions} srcLang="en" label={captionsLabel} default />
              )}
            </video>
          )}
        </div>
      )}

      {!hasVideo && imageSrc && (
        <div
          className="pointer-events-none absolute z-0 overflow-hidden rounded-b-[11px]"
          style={{
            left: `${LEFT_PCT}%`,
            top: `${TOP_PCT}%`,
            width: `${WIDTH_PCT}%`,
            height: `${HEIGHT_PCT}%`,
          }}
        >
          <img src={imageSrc} alt="" className="block size-full object-cover object-top" />
        </div>
      )}

      <svg
        viewBox={`0 0 ${SAFARI_WIDTH} ${SAFARI_HEIGHT}`}
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="pointer-events-none absolute inset-0 z-10 size-full"
        style={{ transform: "translateZ(0)" }}
        aria-hidden
      >
        <defs>
          <mask id="safariPunch" maskUnits="userSpaceOnUse">
            <rect x="0" y="0" width={SAFARI_WIDTH} height={SAFARI_HEIGHT} fill="white" />
            <path
              d="M1 52H1201V741C1201 747.075 1196.08 752 1190 752H12C5.92486 752 1 747.075 1 741V52Z"
              fill="black"
            />
          </mask>
          <clipPath id="safariPath">
            <rect width={SAFARI_WIDTH} height={SAFARI_HEIGHT} fill="white" />
          </clipPath>
        </defs>

        <g clipPath="url(#safariPath)" mask={hasMedia ? "url(#safariPunch)" : undefined}>
          <path
            d="M0 52H1202V741C1202 747.627 1196.63 753 1190 753H12C5.37258 753 0 747.627 0 741V52Z"
            className="fill-[#E5E5E5] dark:fill-[#404040]"
          />
          <path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M0 12C0 5.37258 5.37258 0 12 0H1190C1196.63 0 1202 5.37258 1202 12V52H0L0 12Z"
            className="fill-[#E5E5E5] dark:fill-[#404040]"
          />
          <path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M1.06738 12C1.06738 5.92487 5.99225 1 12.0674 1H1189.93C1196.01 1 1200.93 5.92487 1200.93 12V51H1.06738V12Z"
            className="fill-white dark:fill-[#262626]"
          />
          <circle cx="27" cy="25" r="6" className="fill-[#E5E5E5] dark:fill-[#404040]" />
          <circle cx="47" cy="25" r="6" className="fill-[#E5E5E5] dark:fill-[#404040]" />
          <circle cx="67" cy="25" r="6" className="fill-[#E5E5E5] dark:fill-[#404040]" />
          <path
            d="M286 17C286 13.6863 288.686 11 292 11H946C949.314 11 952 13.6863 952 17V35C952 38.3137 949.314 41 946 41H292C288.686 41 286 38.3137 286 35V17Z"
            className="fill-[#E5E5E5] dark:fill-[#404040]"
          />
          <g className="mix-blend-luminosity">
            <path
              d="M566.269 32.0852H572.426C573.277 32.0852 573.696 31.6663 573.696 30.7395V25.9851C573.696 25.1472 573.353 24.7219 572.642 24.6521V23.0842C572.642 20.6721 571.036 19.5105 569.348 19.5105C567.659 19.5105 566.053 20.6721 566.053 23.0842V24.6711C565.393 24.7727 565 25.1917 565 25.9851V30.7395C565 31.6663 565.418 32.0852 566.269 32.0852ZM567.272 22.97C567.272 21.491 568.211 20.6785 569.348 20.6785C570.478 20.6785 571.423 21.491 571.423 22.97V24.6394L567.272 24.6458V22.97Z"
              fill="#A3A3A3"
            />
          </g>
          <g className="mix-blend-luminosity">
            <text x="580" y="30" fill="#A3A3A3" fontSize="12" fontFamily="Arial, sans-serif">
              {url}
            </text>
          </g>
        </g>
      </svg>
    </div>
  );
}
