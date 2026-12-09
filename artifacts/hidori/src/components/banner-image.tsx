interface BannerImageProps {
  src: string;
  alt: string;
  className?: string;
}

export function BannerImage({ src, alt, className = "" }: BannerImageProps) {
  return (
    <div className={`relative w-full overflow-hidden rounded-lg bg-muted ${className}`} style={{ aspectRatio: '1.91 / 1' }}>
      <img
        src={src}
        alt={alt}
        className="absolute inset-0 h-full w-full object-contain"
        loading="lazy"
      />
    </div>
  );
}
