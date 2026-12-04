import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { cn } from '../../lib/cn';

// shadcn/ui-style buttons, in plain Tailwind (no Radix).
const VARIANT = {
  default: 'bg-primary text-primary-foreground shadow-xs hover:bg-primary/90',
  brand: 'bg-brand text-brand-foreground shadow-xs hover:bg-brand/90',
  secondary: 'bg-secondary text-secondary-foreground hover:bg-secondary/80',
  outline: 'border bg-background shadow-xs hover:bg-accent hover:text-accent-foreground',
  ghost: 'hover:bg-accent hover:text-accent-foreground',
  destructive: 'bg-destructive text-white shadow-xs hover:bg-destructive/90',
  link: 'text-foreground underline-offset-4 hover:underline',
} as const;
const SIZE = {
  default: 'h-9 px-4 py-2 text-sm',
  sm: 'h-8 gap-1.5 px-3 text-sm',
  xs: 'h-7 gap-1 rounded-md px-2 text-xs',
  icon: 'size-9',
  'icon-sm': 'size-8',
} as const;

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: keyof typeof VARIANT;
  size?: keyof typeof SIZE;
};

export const buttonClass = (
  variant: keyof typeof VARIANT = 'default',
  size: keyof typeof SIZE = 'default',
) =>
  cn(
    'inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-md font-medium transition-colors',
    'disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*=size-])]:size-4',
    VARIANT[variant],
    SIZE[size],
  );

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant, size, className, type = 'button', ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cn(buttonClass(variant, size), className)}
      {...props}
    />
  );
});
