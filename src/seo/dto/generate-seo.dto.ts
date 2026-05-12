import { IsArray, IsNotEmpty, IsString, ArrayMinSize } from 'class-validator';
import { Transform } from 'class-transformer';

export class GenerateSeoDto {
  @IsString()
  @IsNotEmpty({ message: 'product_name is required' })
  product_name: string;

  @IsString()
  @IsNotEmpty({ message: 'category is required' })
  category: string;

  /**
   * Keywords can be supplied as a pre-joined string ("wireless, earbuds, noise cancelling")
   * or as an array ["wireless", "earbuds"]. Both are normalised to a comma-separated string
   * before being forwarded to Flowise.
   */
  @Transform(({ value }) =>
    Array.isArray(value) ? value.join(', ') : value,
  )
  @IsString()
  @IsNotEmpty({ message: 'keywords is required' })
  keywords: string;
}
